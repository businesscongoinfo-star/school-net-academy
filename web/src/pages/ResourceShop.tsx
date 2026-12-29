import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDownToLine, BookOpen, CheckCircle2, FileCheck2, FileText, Layers3, Mail, Pencil, Plus, RefreshCw, ShoppingBag, Wallet } from 'lucide-react';
import { ApiError, del, get, patch, post } from '../lib/api';
import { preserveAuthForNextNavigation, useAuth } from '../lib/auth';
import { formatDate, formatNumber } from '../lib/format';
import { useLanguage, translate } from '../lib/language';
import { Badge, Button, Card, EmptyState, Field, Input, PageHeader, Select, StatCard, Textarea } from '../components/ui';
import { ReceiptDocument, type ReceiptDocumentData } from '../components/ReceiptDocument';

/** Achat d'un document en RDC : OPT Gateway (carte USD ou CDF, mobile money CDF). */
type OptgatewayQuote = { options: { card: boolean; mobileMoney: boolean; usd: boolean };
  prices: { USD: number | null; CDF: number }; rate: { cdfPerUsd: number; setAt: string | null } | null };

function OptgatewayBuy({ resourceId, studentId, isParent, onChanged }: {
  resourceId: string; studentId: string; isParent: boolean; onChanged: () => void;
}) {
  const __snaLanguage = useLanguage();
  const t = (text: string) => translate(__snaLanguage, text);
  const [chosen, setMethod] = useState<'card_usd' | 'card_cdf' | 'mobile_money'>('card_usd');
  const [phone, setPhone] = useState('');
  const [reference, setReference] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string>('');
  const ready = !isParent || Boolean(studentId);
  const quote = useQuery({
    queryKey: ['resource-shop', 'optgateway-quote', resourceId, studentId],
    enabled: ready,
    queryFn: () => get<OptgatewayQuote>(`/resource-shop/resources/${encodeURIComponent(resourceId)}/optgateway-quote?${new URLSearchParams(isParent ? { studentId } : {})}`),
  });
  const options = quote.data?.options;
  // Sans taux plateforme, le paiement USD n'est pas proposé : on reste en carte CDF.
  const method = chosen === 'card_usd' && options && !options.usd ? 'card_cdf' : chosen;
  const price = method === 'card_usd' ? quote.data?.prices.USD ?? undefined : quote.data?.prices.CDF;
  const priceLabel = method === 'card_usd' ? 'USD' : 'CDF';

  const pay = useMutation({
    mutationFn: () => post<{ ok: boolean; reference: string; url?: string | null; waiting?: boolean }>(
      `/resource-shop/resources/${encodeURIComponent(resourceId)}/purchase-optgateway`,
      {
        ...(isParent ? { studentId } : {}),
        ...(method === 'mobile_money' ? { method: 'mobile_money', phone: phone || null } : { method: 'card', currency: method === 'card_cdf' ? 'CDF' : 'USD' }),
      },
    ),
    onSuccess: (result) => {
      setError('');
      onChanged();
      // Carte : page sécurisée OPT Gateway. Mobile money : validation sur le téléphone du client.
      const url = safeOptgatewayCheckoutUrl(result.url);
      if (url) {
        preserveAuthForNextNavigation();
        window.location.assign(url);
        return;
      }
      setReference(result.reference);
      setMessage(t('Validez le paiement sur votre téléphone, puis cliquez sur « Vérifier mon paiement ».'));
    },
    onError: (reason) => setError(reason instanceof ApiError ? t(reason.message) : t('Impossible de démarrer le paiement.')),
  });

  const check = useMutation({
    mutationFn: (ref: string) => post<{ ok: boolean; state: string; message?: string }>(`/resource-shop/purchases/${encodeURIComponent(ref)}/confirm`, {}),
    onSuccess: (result) => {
      onChanged();
      if (result.state === 'paye') {
        setReference(null); setError(''); setMessage(t('Paiement confirmé par OPT Gateway. Le document est maintenant débloqué.'));
      } else if (result.state === 'echec') {
        setReference(null); setMessage(''); setError(t('Le paiement a échoué ou a été annulé. Vous pouvez réessayer.'));
      } else {
        setError(''); setMessage(t('Le paiement est encore en attente chez OPT Gateway. Ne recommencez pas ; vérifiez à nouveau dans quelques instants.'));
      }
    },
    onError: (reason) => setError(reason instanceof ApiError ? t(reason.message) : t('Vérification impossible pour le moment.')),
  });

  const canPay = ready && Boolean(options) && !pay.isPending && !reference
    && (method === 'mobile_money' ? Boolean(options?.mobileMoney && phone.trim()) : Boolean(options?.card));

  return (
    <div className="stack gap-8">
      {quote.isLoading && ready && <p className="small muted">{t('Chargement des tarifs OPT Gateway…')}</p>}
      {quote.isError && <p role="alert" className="error-text">{quote.error instanceof ApiError ? t(quote.error.message) : t('Tarif indisponible.')}</p>}
      {options && <>
        <div className="row gap-8 wrap">
          <Field label={t('Mode de paiement')}>
            <Select value={method} disabled={Boolean(reference)} onChange={(event) => setMethod(event.target.value as typeof method)}>
              {options.card && options.usd && <option value="card_usd">{t('Carte bancaire · USD')}</option>}
              {options.card && <option value="card_cdf">{t('Carte bancaire · CDF')}</option>}
              {options.mobileMoney && <option value="mobile_money">{t('Mobile Money · CDF')}</option>}
            </Select>
          </Field>
          {method === 'mobile_money' && <Field label={t('Numéro Mobile Money')}>
            <Input value={phone} disabled={Boolean(reference)} placeholder="+243 97 000 00 00" onChange={(event) => setPhone(event.target.value)} />
          </Field>}
        </div>
        {price !== undefined && <p className="small"><span>{t('Prix du document')} : </span><strong>{formatNumber(price)} {priceLabel}</strong></p>}
        {quote.data?.rate && <p className="tiny muted">{`${t('Taux de la plateforme')} : 1 USD = ${formatNumber(quote.data.rate.cdfPerUsd)} CDF`}</p>}
        <p className="tiny muted">{t('Le document reste verrouillé jusqu’à la confirmation d’OPT Gateway.')}</p>
        {!reference && <Button variant="primary" icon={ShoppingBag} loading={pay.isPending} disabled={!canPay}
          onClick={() => pay.mutate()}>{t('Payer avec OPT Gateway')}</Button>}
        {reference && <Button variant="ghost" loading={check.isPending} onClick={() => check.mutate(reference)}>{t('Vérifier mon paiement')}</Button>}
      </>}
      {message && <p role="status" className="small">{message}</p>}
      {error && <p role="alert" className="error-text">{error}</p>}
    </div>
  );
}



type LevelKind = 'tous' | 'classe' | 'cycle' | 'filiere' | 'niveau' | 'semestre' | 'autre';
type Level = { id: string; name: string; kind: LevelKind; classId: string | null; programId: string | null;
  matchValue: string | null; className: string | null; programName: string | null };
type SchoolOption = { id: string; name: string; level?: string; code?: string; degree?: string };
type Operator = { code: string; label: string; collectionBps: number; payoutBps: number };
type StudentOption = { id: string; name: string; studentType: string; className: string | null; programName: string | null; level: string | null };
type ShopContext = { role: string; buyerName: string; shopEnabled: boolean; school: { id: string; name: string; kind: string; institutionType: string };
  currency: string; decimals: number; country: string; onlineCollection: boolean; paymentReady: boolean;
  paymentReason: string | null; operators: Operator[]; classes?: SchoolOption[]; programs?: SchoolOption[];
  optgateway?: { available: boolean; card: boolean; mobileMoney: boolean };
  students?: StudentOption[]; student?: StudentOption };
type Purchase = { id: string; reference: string; status: 'en_attente' | 'paye' | 'echec'; operator: string;
  createdAt: string; confirmedAt: string | null; checkoutUrl: string | null };
type Resource = { id: string; title: string; description: string | null; fileName: string; mime: string; size: number;
  priceMinor: number; currency: string; status: 'brouillon' | 'publie' | 'archive'; targets: Level[];
  purchase: Purchase | null; salesCount: number; createdAt: string; updatedAt: string };
type ShopPurchase = { id: string; reference: string; status: 'en_attente' | 'paye' | 'echec'; buyerRole: string;
  buyerName: string; studentName: string | null;
  resourceId: string; title: string; description: string | null; fileName: string; mime: string; size: number;
  amountMinor: number; chargedMinor: number; currency: string; operator: string; emailDeliveryStatus: string | null;
  emailSentAt: string | null; createdAt: string; confirmedAt: string | null; checkoutUrl: string | null;
  downloadUrl: string | null; verificationToken: string | null };
type SalesCurrencySummary = { currency: string; decimals: number; totalPurchases: number; paidCount: number;
  pendingCount: number; failedCount: number; paidPrincipalMinor: number; paidChargedMinor: number;
  paidFeesMinor: number; pendingPrincipalMinor: number; pendingChargedMinor: number };
type SalesStudent = { studentId: string; studentName: string; currency: string; decimals: number;
  purchaseCount: number; paidCount: number; paidPrincipalMinor: number; paidChargedMinor: number; latestAt: string | null };
type ResourceSale = { id: string; reference: string; buyerRole: 'parent' | 'student'; buyerName: string;
  buyerEmail: string | null; beneficiaryId: string | null; beneficiaryName: string | null;
  resourceId: string | null; resourceTitle: string; resourceFileName: string | null;
  amountMinor: number; chargedMinor: number; currency: string; decimals: number; operator: string;
  status: 'en_attente' | 'paye' | 'echec'; createdAt: string; confirmedAt: string | null;
  emailDeliveryStatus: string | null };
type SalesResponse = { summary: { totalPurchases: number; paidCount: number; pendingCount: number;
  failedCount: number; unassignedBeneficiaryCount: number; byCurrency: SalesCurrencySummary[] };
  students: SalesStudent[]; items: ResourceSale[];
  pagination: { limit: number; offset: number; total: number; hasMore: boolean } };
type Quote = { principalMinor: number; totalMinor: number; surchargeMinor: number; collectionFeeMinor: number;
  payoutFeeMinor: number; currency: string; operator: string; operatorLabel: string };
type PurchaseCheck = { state: string; checkoutUrl?: string | null; message?: string };
type ResourceFormValue = { title: string; description: string; priceMinor: number; levelIds: string[];
  status: 'brouillon' | 'publie' | 'archive'; fileName?: string; data?: string };

const LEVEL_LABELS: Record<LevelKind, string> = {
  tous: 'Tous les niveaux', classe: 'Classe', cycle: 'Cycle', filiere: 'Filière',
  niveau: 'Niveau / année', semestre: 'Semestre', autre: 'Autre cible',
};
const KIND_LABELS: Record<string, string> = { eleve: 'Élève', etudiant: 'Étudiant' };
const MAX_FILE_BYTES = 2 * 1024 * 1024;

function formatMinor(amount: number, currency: string, decimals: number) {
  return `${new Intl.NumberFormat('fr-FR', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })
    .format((Number(amount) || 0) / (10 ** decimals))} ${currency}`;
}

function readFile(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('Fichier illisible.'));
    reader.onerror = () => reject(new Error('Fichier illisible.'));
    reader.readAsDataURL(file);
  });
}

/** Page de paiement OPT Gateway : seulement https sur *.optgateway.com, sans identifiants ni port. */
function safeOptgatewayCheckoutUrl(value: unknown) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    return url.protocol === 'https:' && (host === 'optgateway.com' || host.endsWith('.optgateway.com'))
      && !url.username && !url.password && (!url.port || url.port === '443') ? url.href : null;
  } catch { return null; }
}

function safeCheckoutUrl(value: unknown) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    return url.protocol === 'https:' && (host === 'monerails.com' || host.endsWith('.monerails.com'))
      && !url.username && !url.password && (!url.port || url.port === '443') ? url.href : null;
  } catch { return null; }
}

function targetName(level: Level) {
  if (level.kind === 'tous') return level.name;
  if (level.className) return `${level.name} · ${level.className}`;
  if (level.programName) return `${level.name} · ${level.programName}`;
  return `${level.name} · ${LEVEL_LABELS[level.kind] ?? level.kind}`;
}

function statusLabel(status: string) {
  if (status === 'paye') return 'Payé';
  if (status === 'en_attente') return 'En attente';
  if (status === 'echec') return 'Échec';
  if (status === 'publie') return 'Publié';
  if (status === 'archive') return 'Archivé';
  if (status === 'envoye') return 'Envoyé';
  return 'Brouillon';
}

function ResourceEditorForm({
  context, levels, resource, saving, onSave, onCancel,
}: {
  context: ShopContext; levels: Level[]; resource: Resource | null; saving: boolean;
  onSave: (value: ResourceFormValue) => void; onCancel?: () => void;
}) {
  const language = useLanguage();
  const t = (value: string) => translate(language, value);
  const [title, setTitle] = useState(resource?.title ?? '');
  const [description, setDescription] = useState(resource?.description ?? '');
  const [price, setPrice] = useState(resource
    ? String(resource.priceMinor / (10 ** context.decimals)) : '');
  const [levelIds, setLevelIds] = useState(resource?.targets.map((level) => level.id) ?? []);
  const [status, setStatus] = useState<ResourceFormValue['status']>(resource?.status ?? 'publie');
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    setTitle(resource?.title ?? ''); setDescription(resource?.description ?? '');
    setPrice(resource ? String(resource.priceMinor / (10 ** context.decimals)) : '');
    setLevelIds(resource?.targets.map((level) => level.id) ?? []);
    setStatus(resource?.status ?? 'publie'); setFile(null); setError('');
  }, [resource?.id, context.decimals]);

  function toggleLevel(id: string) {
    setLevelIds((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id]);
  }

  async function submit(event: FormEvent) {
    event.preventDefault(); setError('');
    const numeric = Number(price.replace(',', '.'));
    const priceMinor = Math.round(numeric * (10 ** context.decimals));
    if (!title.trim()) { setError(t('Indiquez le nom du document.')); return; }
    if (!Number.isFinite(numeric) || numeric <= 0 || priceMinor <= 0) { setError(t('Indiquez un prix individuel supérieur à zéro.')); return; }
    if (!levelIds.length) { setError(t('Choisissez au moins une cible de niveau.')); return; }
    if (!resource && !file) { setError(t('Choisissez le fichier pédagogique à téléverser.')); return; }
    if (file && file.size > MAX_FILE_BYTES) { setError(t('Le fichier doit peser au plus 2 Mo.')); return; }
    try {
      const payload: ResourceFormValue = { title: title.trim(), description: description.trim(), priceMinor, levelIds, status };
      if (file) { payload.fileName = file.name; payload.data = await readFile(file); }
      onSave(payload);
    } catch (reason) { setError(reason instanceof Error ? t(reason.message) : t('Lecture du fichier impossible.')); }
  }

  return <Card className="card-pad">
    <div className="row gap-10" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
      <div><h2>{resource ? t('Modifier une ressource') : t('Ajouter un document pédagogique')}</h2>
        <p className="small muted">{t('Achat à l’unité : chaque document possède son propre prix.')}</p></div>
      {resource && onCancel && <Button variant="ghost" onClick={onCancel}>{t('Annuler')}</Button>}
    </div>
    <form className="stack gap-12" onSubmit={(event) => void submit(event)}>
      <div className="grid grid-2">
        <Field label={t('Nom du document')} required><Input maxLength={120} value={title} onChange={(event) => setTitle(event.target.value)} placeholder={t('Ex. Syllabaire de mathématiques')} /></Field>
        <Field label={`${t('Prix individuel')} · ${context.currency}`} required><Input inputMode="decimal" type="number" min="0.01" step={context.decimals === 0 ? '1' : '0.01'} value={price} onChange={(event) => setPrice(event.target.value)} placeholder={context.decimals === 0 ? '5000' : '12.50'} /></Field>
      </div>
      <Field label={t('Description')}><Textarea rows={3} maxLength={1000} value={description} onChange={(event) => setDescription(event.target.value)} placeholder={t('Décrivez brièvement le contenu du document.')} /></Field>
      <Field label={resource ? t('Remplacer le fichier (facultatif)') : t('Fichier pédagogique · 2 Mo maximum')} required={!resource}>
        <Input type="file" accept=".pdf,.jpg,.jpeg,.png,.webp,.docx,.pptx,.xlsx,application/pdf,image/jpeg,image/png,image/webp,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.presentationml.presentation,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(event) => setFile(event.target.files?.[0] ?? null)} />
        {resource && <span className="hint">{t('Fichier actuel :')} {resource.fileName}</span>}
      </Field>
      <div>
        <strong className="small">{t('Niveaux, classes, cycles ou filières concernés')} *</strong>
        <p className="tiny muted">{t('Les personnes ne verront que les documents correspondant à leur fiche scolaire ou universitaire.')}</p>
        {!levels.length ? <p className="small muted">{t('Créez d’abord une cible dans l’onglet Niveaux et cibles.')}</p> :
          <div className="grid grid-2 mt-8">{levels.map((level) => <label key={level.id} className="checkbox">
            <input type="checkbox" checked={levelIds.includes(level.id)} onChange={() => toggleLevel(level.id)} />
            <span>{targetName(level)}</span>
          </label>)}</div>}
      </div>
      <Field label={t('Publication')}>
        <Select value={status} onChange={(event) => setStatus(event.target.value as ResourceFormValue['status'])}>
          <option value="publie">{t('Publié')}</option><option value="brouillon">{t('Brouillon')}</option><option value="archive">{t('Archivé')}</option>
        </Select>
      </Field>
      {error && <p role="alert" className="error-text">{error}</p>}
      <div className="row gap-8 wrap"><Button type="submit" variant="primary" icon={resource ? Pencil : Plus} loading={saving}>{resource ? t('Enregistrer les modifications') : t('Téléverser et enregistrer')}</Button></div>
    </form>
  </Card>;
}

export function ResourceShop({ embedded = false }: { embedded?: boolean }) {
  const language = useLanguage();
  const t = (value: string) => translate(language, value);
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const isAdmin = user?.role === 'admin';
  const isParent = user?.role === 'parent';
  const isStudent = user?.role === 'student';
  const [studentId, setStudentId] = useState('');
  const [operator, setOperator] = useState('');
  const [buyerTab, setBuyerTab] = useState<'catalogue' | 'achats'>('catalogue');
  const [adminTab, setAdminTab] = useState<'ressources' | 'cibles' | 'ventes'>('ressources');
  const [selectedResource, setSelectedResource] = useState('');
  const [openReceiptId, setOpenReceiptId] = useState<string | null>(null);
  const [editingResource, setEditingResource] = useState<Resource | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [levelName, setLevelName] = useState('');
  const [levelKind, setLevelKind] = useState<LevelKind>('niveau');
  const [levelClassId, setLevelClassId] = useState('');
  const [levelProgramId, setLevelProgramId] = useState('');
  const [levelMatchValue, setLevelMatchValue] = useState('');
  const [levelError, setLevelError] = useState('');
  const handledReference = useRef('');

  const context = useQuery({ queryKey: ['resource-shop', 'context'], queryFn: () => get<ShopContext>('/resource-shop/context') });
  const shopContext = context.data;
  // RDC : les achats passent par OPT Gateway (carte USD/CDF, mobile money CDF).
  // Pays de l'établissement, pas la disponibilité : une école RDC non prête ne doit pas basculer vers Monerails.
  const rdc = shopContext?.country === 'CD';
  const levelsQuery = useQuery({ queryKey: ['resource-shop', 'levels'], queryFn: () => get<{ items: Level[] }>('/resource-shop/levels'), enabled: isAdmin });
  const levels = levelsQuery.data?.items ?? [];
  const students = shopContext?.students ?? [];
  const activeStudentId = isParent ? studentId : '';
  const resourcesQuery = useQuery({
    queryKey: ['resource-shop', 'resources', isAdmin ? 'admin' : user?.id, activeStudentId],
    enabled: Boolean(shopContext && (isAdmin || (shopContext.shopEnabled && (isStudent || (isParent && activeStudentId))))),
    queryFn: () => get<{ items: Resource[] }>(`/resource-shop/resources${isParent ? `?studentId=${encodeURIComponent(activeStudentId)}` : ''}`),
  });
  const resources = resourcesQuery.data?.items ?? [];
  const purchasesQuery = useQuery({
    queryKey: ['resource-shop', 'purchases', user?.id],
    queryFn: () => get<{ items: ShopPurchase[] }>('/resource-shop/purchases'),
    enabled: Boolean(!isAdmin && user),
  });
  const purchases = purchasesQuery.data?.items ?? [];
  const receiptReference = searchParams.get('recu') ?? '';
  useEffect(() => {
    if (!receiptReference || isAdmin || !user) return;
    setBuyerTab('achats');
    if (!purchasesQuery.data) return;
    const match = purchasesQuery.data.items.find((item) => item.reference === receiptReference);
    if (!match) return;
    setOpenReceiptId(match.id);
    const next = new URLSearchParams(searchParams);
    next.delete('recu');
    setSearchParams(next, { replace: true });
  }, [receiptReference, isAdmin, user?.id, purchasesQuery.data, searchParams, setSearchParams]);
  const salesQuery = useInfiniteQuery({
    queryKey: ['resource-shop', 'sales'],
    queryFn: ({ pageParam }) => get<SalesResponse>(`/resource-shop/sales?limit=100&offset=${pageParam}`),
    initialPageParam: 0,
    getNextPageParam: (lastPage) => lastPage.pagination.hasMore
      ? lastPage.pagination.offset + lastPage.pagination.limit : undefined,
    enabled: isAdmin && adminTab === 'ventes',
  });
  const salesSummary = salesQuery.data?.pages[0]?.summary;
  const salesStudents = salesQuery.data?.pages[0]?.students ?? [];
  const salesItems = salesQuery.data?.pages.flatMap((page) => page.items) ?? [];

  useEffect(() => {
    if (isParent && !studentId && students.length) setStudentId(students[0].id);
  }, [isParent, studentId, students]);
  useEffect(() => {
    if (!isAdmin && shopContext && !shopContext.shopEnabled) setBuyerTab('achats');
  }, [isAdmin, shopContext?.shopEnabled]);
  useEffect(() => {
    const first = shopContext?.operators?.[0]?.code;
    if (first && (!operator || !shopContext?.operators.some((item) => item.code === operator))) setOperator(first);
  }, [shopContext?.operators, operator]);

  const invalidateBuyer = () => {
    void queryClient.invalidateQueries({ queryKey: ['resource-shop', 'resources'] });
    void queryClient.invalidateQueries({ queryKey: ['resource-shop', 'purchases'] });
  };
  const invalidateAdmin = () => {
    void queryClient.invalidateQueries({ queryKey: ['resource-shop', 'resources'] });
    void queryClient.invalidateQueries({ queryKey: ['resource-shop', 'levels'] });
    void queryClient.invalidateQueries({ queryKey: ['resource-shop', 'sales'] });
  };

  const createLevel = useMutation({
    mutationFn: () => post('/resource-shop/levels', {
      name: levelName.trim(), kind: levelKind,
      ...(levelClassId ? { classId: levelClassId } : {}),
      ...(levelProgramId ? { programId: levelProgramId } : {}),
      ...(levelMatchValue.trim() ? { matchValue: levelMatchValue.trim() } : {}),
    }),
    onSuccess: () => { setLevelName(''); setLevelMatchValue(''); setLevelClassId(''); setLevelProgramId(''); setLevelError(''); invalidateAdmin(); },
    onError: (reason) => setLevelError(reason instanceof ApiError ? reason.message : t('Création de la cible impossible.')),
  });
  const removeLevel = useMutation({
    mutationFn: (id: string) => del<{ ok: boolean }>(`/resource-shop/levels/${encodeURIComponent(id)}`),
    onSuccess: invalidateAdmin,
    onError: (reason) => setLevelError(reason instanceof Error ? t(reason.message) : t('Suppression impossible.')),
  });
  const saveResource = useMutation({
    mutationFn: ({ id, body }: { id?: string; body: ResourceFormValue }) => id
      ? patch(`/resource-shop/resources/${encodeURIComponent(id)}`, body)
      : post('/resource-shop/resources', body),
    onSuccess: () => { setEditingResource(null); setNotice(t('Document enregistré.')); setError(''); invalidateAdmin(); },
    onError: (reason) => setError(reason instanceof ApiError ? t(reason.message) : t('Enregistrement de la ressource impossible.')),
  });
  const patchResource = useMutation({
    mutationFn: ({ id, body }: { id: string; body: Partial<ResourceFormValue> }) => patch(`/resource-shop/resources/${encodeURIComponent(id)}`, body),
    onSuccess: () => { setNotice(t('Ressource mise à jour.')); setError(''); invalidateAdmin(); },
    onError: (reason) => setError(reason instanceof ApiError ? t(reason.message) : t('Modification impossible.')),
  });

  const quote = useQuery({
    queryKey: ['resource-shop', 'quote', selectedResource, studentId, operator],
    enabled: Boolean(!isAdmin && selectedResource && operator && (isStudent || studentId)),
    queryFn: () => get<{ quote: Quote }>(`/resource-shop/resources/${encodeURIComponent(selectedResource)}/quote?${new URLSearchParams({
      operator, ...(isParent ? { studentId } : {}),
    })}`).then((result) => result.quote),
  });
  const startPurchase = useMutation({
    mutationFn: ({ id, resume = false }: { id: string; resume?: boolean }) => resume
      ? post<{ purchase: { reference?: string; status?: string; checkoutUrl: string | null }; ok: boolean; uncertain?: boolean; error?: string }>(`/resource-shop/purchases/${encodeURIComponent(id)}/resume`, {})
      : post<{ purchase: { reference: string; status: string; checkoutUrl: string | null }; ok: boolean; uncertain?: boolean; error?: string }>(
        `/resource-shop/resources/${encodeURIComponent(id)}/purchase`, { operator, ...(isParent ? { studentId } : {}) }),
    onSuccess: (result) => {
      setError(''); invalidateBuyer();
      const checkoutUrl = safeCheckoutUrl(result.purchase?.checkoutUrl);
      if (result.ok && checkoutUrl) {
        setNotice(t('Ouverture de la page sécurisée Monerails…'));
        preserveAuthForNextNavigation();
        window.location.assign(checkoutUrl);
      } else if (result.ok && result.purchase?.status === 'paye') {
        setNotice(t('Paiement confirmé par Monerails. Votre document est disponible dans Mes achats.'));
      } else {
        setNotice(t(result.error || 'Session de paiement en préparation. Vérifiez le statut avant de recommencer.'));
      }
    },
    onError: (reason) => setError(reason instanceof ApiError ? t(reason.message) : t('Impossible de démarrer le paiement.')),
  });
  const verifyPurchase = useMutation({
    mutationFn: (reference: string) => post<PurchaseCheck>(`/resource-shop/purchases/${encodeURIComponent(reference)}/confirm`, {}),
    onSuccess: (result) => {
      setError(''); setNotice(result.state === 'paye'
        ? t('Paiement confirmé par Monerails. Le document est maintenant débloqué.')
        : result.state === 'echec' ? t('Monerails indique que le paiement a échoué. Vous pouvez réessayer depuis le catalogue.')
          : t(result.message || 'Le paiement est encore en attente chez Monerails. Ne recommencez pas; vérifiez à nouveau dans quelques instants.'));
      invalidateBuyer();
    },
    onError: (reason) => setError(reason instanceof ApiError ? t(reason.message) : t('Vérification serveur du paiement impossible.')),
  });
  const resendEmail = useMutation({
    mutationFn: (reference: string) => post<{ deliveryStatus: string; message: string }>(`/resource-shop/purchases/${encodeURIComponent(reference)}/email-link`, {}),
    onSuccess: (result) => { setNotice(t(result.message)); invalidateBuyer(); },
    onError: (reason) => setError(reason instanceof ApiError ? t(reason.message) : t('Envoi du lien sécurisé impossible.')),
  });

  const returnReference = searchParams.get('ref') ?? '';
  useEffect(() => {
    if (!returnReference || isAdmin || !user || handledReference.current === returnReference) return;
    handledReference.current = returnReference;
    post<PurchaseCheck>(`/resource-shop/purchases/${encodeURIComponent(returnReference)}/confirm`, {})
      .then((result) => {
        setNotice(result.state === 'paye'
          ? t('Paiement confirmé par Monerails. Le document est maintenant disponible dans Mes achats.')
          : t(result.message || 'Retour de paiement reçu. La confirmation est encore en attente côté Monerails.'));
        invalidateBuyer();
      })
      .catch((reason) => setError(reason instanceof ApiError ? t(reason.message) : t('Vérification serveur du paiement impossible.')))
      .finally(() => setSearchParams((current) => {
        const next = new URLSearchParams(current); next.delete('paiement'); next.delete('ref'); return next;
      }, { replace: true }));
  }, [returnReference, isAdmin, user?.id, setSearchParams]);

  function submitLevel(event: FormEvent) {
    event.preventDefault(); setLevelError('');
    if (!levelName.trim()) { setLevelError(t('Saisissez un nom de niveau ou de cible.')); return; }
    createLevel.mutate();
  }

  const decimals = shopContext?.decimals ?? 0;

  if (!embedded && isStudent) return <div className="page-content"><PageHeader title={t('Boutique de ressources pédagogiques')} /><Card className="card-pad"><p>{t('Ouvrez la boutique depuis votre espace étudiant.')}</p></Card></div>;

  return <div className={embedded ? 'resource-shop-embedded' : 'page-content'} dir={language === 'ar' ? 'rtl' : 'ltr'}>
    {!embedded && <PageHeader title={t('Boutique de ressources pédagogiques')}
      subtitle={t('Documents scolaires et universitaires à l’achat individuel : supports, syllabaires et cours.')} />}
    {context.isLoading && <Card className="card-pad"><p>{t('Chargement de la boutique…')}</p></Card>}
    {context.isError && <Card className="card-pad"><EmptyState icon={BookOpen} title={t('Boutique indisponible')} description={t('Impossible de charger les informations de votre établissement.')} /></Card>}
    {shopContext && <>
      {isAdmin ? <>
        {!shopContext.shopEnabled && <Card className="card-pad">
          <p role="status"><strong>{t('La boutique est désactivée par la super-administration.')}</strong></p>
          <p className="small muted">{t('Les achats ne sont plus possibles; la direction conserve l’accès au catalogue de gestion et à l’historique des transactions.')}</p>
        </Card>}
        <Card className="card-pad resource-wallet-note">
          <div className="row gap-10"><Wallet size={20} /><strong>{t('Règlement des ventes')}</strong></div>
          <p>{t('Après confirmation Monerails, le montant principal de chaque document est crédité au portefeuille de cet établissement. La direction peut ensuite demander un retrait Mobile Money depuis les encaissements avancés. Le versement direct à un compte marchand distinct par école n’est pas proposé par le mode de collecte actuellement configuré.')}</p>
          <Link to="/app/paiements-avances?onglet=encaissements">{t('Ouvrir les encaissements et retraits')}</Link>
        </Card>
        <div className="row gap-8 wrap resource-tabs" role="tablist" aria-label={t('Gestion de la boutique')}>
          {([['ressources','Ressources'],['cibles','Niveaux et cibles'],['ventes','Ventes']] as const).map(([key,label]) =>
            <Button key={key} role="tab" aria-selected={adminTab === key} variant={adminTab === key ? 'primary' : 'secondary'} onClick={() => setAdminTab(key)}>{t(label)}</Button>)}
        </div>
        {adminTab === 'cibles' && <>
          <Card className="card-pad">
            <h2>{t('Niveaux et cibles configurables')}</h2>
            <p className="small muted">{t('Créez les repères de votre établissement : classes, cycles, filières, niveaux (L1–L3, M1–M2), semestres ou une cible personnalisée.')}</p>
            <form className="stack gap-12" onSubmit={submitLevel}>
              <div className="grid grid-2">
                <Field label={t('Type de cible')}><Select value={levelKind} onChange={(event) => { setLevelKind(event.target.value as LevelKind); setLevelClassId(''); setLevelProgramId(''); }}>
                  {Object.entries(LEVEL_LABELS).map(([key,label]) => <option key={key} value={key}>{t(label)}</option>)}
                </Select></Field>
                <Field label={t('Nom affiché')} required><Input maxLength={80} value={levelName} onChange={(event) => setLevelName(event.target.value)} placeholder={t('Ex. Terminale A, L1, M2, Semestre 1')} /></Field>
              </div>
              {levelKind === 'classe' && <Field label={t('Classe associée (facultatif)')}><Select value={levelClassId} onChange={(event) => {
                const id = event.target.value; setLevelClassId(id);
                const selected = (shopContext.classes ?? []).find((item) => item.id === id);
                if (selected) { if (!levelName) setLevelName(selected.name); setLevelMatchValue(selected.level || selected.name); }
              }}><option value="">{t('Correspondance par libellé')}</option>{(shopContext.classes ?? []).map((item) => <option key={item.id} value={item.id}>{item.name}{item.level ? ` · ${item.level}` : ''}</option>)}</Select></Field>}
              {levelKind === 'filiere' && <Field label={t('Filière associée (facultatif)')}><Select value={levelProgramId} onChange={(event) => {
                const id = event.target.value; setLevelProgramId(id);
                const selected = (shopContext.programs ?? []).find((item) => item.id === id);
                if (selected) { if (!levelName) setLevelName(selected.name); setLevelMatchValue(selected.name); }
              }}><option value="">{t('Correspondance par libellé')}</option>{(shopContext.programs ?? []).map((item) => <option key={item.id} value={item.id}>{item.name}{item.degree ? ` · ${item.degree}` : ''}</option>)}</Select></Field>}
              {!['tous','classe','filiere'].includes(levelKind) && <Field label={t('Valeur à rapprocher du niveau inscrit')} hint={t('Laissez vide pour utiliser le nom affiché.') }><Input maxLength={100} value={levelMatchValue} onChange={(event) => setLevelMatchValue(event.target.value)} placeholder={t('Ex. L1, M2 ou Semestre 1')} /></Field>}
              {levelError && <p role="alert" className="error-text">{levelError}</p>}
              <Button type="submit" variant="primary" icon={Plus} loading={createLevel.isPending}>{t('Créer la cible')}</Button>
            </form>
          </Card>
          <Card className="card-pad">
            <h3>{t('Cibles de cet établissement')}</h3>
            {levelsQuery.isLoading ? <p>{t('Chargement…')}</p> : !levels.length ? <p className="small muted">{t('Aucune cible configurée. Ajoutez-en une ci-dessus.')}</p> :
              <div className="stack gap-8">{levels.map((level) => <div key={level.id} className="row gap-8 wrap resource-level-row">
                <Layers3 size={17} /><strong>{level.name}</strong><Badge>{t(LEVEL_LABELS[level.kind])}</Badge>
                {(level.className || level.programName || level.matchValue) && <span className="small muted">{level.className || level.programName || level.matchValue}</span>}
                <Button size="sm" variant="ghost" onClick={() => { if (window.confirm(t('Supprimer cette cible ?'))) removeLevel.mutate(level.id); }}>{t('Supprimer')}</Button>
              </div>)}</div>}
          </Card>
        </>}
        {adminTab === 'ressources' && <>
          <Card className="card-pad resource-admin-note">
            <p className="small">{t('Le fichier est privé. Il n’est remis qu’aux comptes qui ont leur propre achat confirmé par le serveur Monerails.')}</p>
            {!shopContext.onlineCollection && <p role="status" className="small">{t('Le paiement en ligne est désactivé. Activez-le dans Paiements avancés pour recevoir des ventes.')}</p>}
            {!shopContext.paymentReady && <p role="status" className="small">{t(shopContext.paymentReason || 'Monerails n’est pas prêt pour les encaissements.')}</p>}
          </Card>
          <ResourceEditorForm key={editingResource?.id ?? 'new-resource'} context={shopContext} levels={levels}
            resource={editingResource} saving={saveResource.isPending}
            onCancel={editingResource ? () => setEditingResource(null) : undefined}
            onSave={(body) => saveResource.mutate({ id: editingResource?.id, body })} />
          {notice && <p role="status" className="success-text">{notice}</p>}{error && <p role="alert" className="error-text">{error}</p>}
          <Card className="card-pad">
            <h2>{t('Catalogue de ressources')}</h2>
            {resourcesQuery.isLoading ? <p>{t('Chargement des ressources…')}</p> : resourcesQuery.isError ? <p role="alert">{t('Impossible de charger les ressources.')}</p>
              : !resources.length ? <EmptyState icon={FileText} title={t('Aucun document ajouté')} description={t('Téléversez le premier document pédagogique ci-dessus.')} />
                : <div className="stack gap-12">{resources.map((resource) => <Card key={resource.id} className="resource-admin-card">
                  <div className="row gap-12 wrap" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
                    <div className="grow"><h3>{resource.title}</h3><p className="small muted">{resource.fileName} · {Math.max(1, Math.ceil(resource.size / 1024))} Ko</p>
                      {resource.description && <p>{resource.description}</p>}
                      <div className="row gap-6 wrap">{resource.targets.map((level) => <Badge key={level.id}>{targetName(level)}</Badge>)}</div>
                    </div>
                    <div className="stack gap-8 resource-admin-actions"><strong>{formatMinor(resource.priceMinor, resource.currency, decimals)}</strong><Badge tone={resource.status === 'publie' ? 'success' : resource.status === 'archive' ? 'neutral' : 'warning'}>{t(statusLabel(resource.status))}</Badge>
                      <span className="tiny muted">{resource.salesCount} {t('vente(s)')}</span>
                      <Button size="sm" icon={Pencil} onClick={() => { setEditingResource(resource); window.scrollTo({ top: 0, behavior: 'smooth' }); }}>{t('Modifier')}</Button>
                    </div>
                  </div>
                </Card>)}</div>}
          </Card>
        </>}
        {adminTab === 'ventes' && <div className="stack gap-14">
          <Card className="card-pad stack gap-14">
            <div className="row gap-10 wrap" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
              <div><h2>{t('Synthèse des ventes')}</h2>
                <p className="small muted">{t('Les totaux encaissés ne comptent que les paiements confirmés par Monerails.')}</p></div>
              <Button variant="ghost" icon={RefreshCw} loading={salesQuery.isFetching} onClick={() => void salesQuery.refetch()}>{t('Actualiser')}</Button>
            </div>
            {salesQuery.isLoading && <p>{t('Chargement des ventes…')}</p>}
            {salesQuery.isError && <p role="alert" className="error-text">{t('Impossible de charger les ventes.')}</p>}
            {salesSummary && <>
              <div className="grid grid-4">
                <StatCard label={t('Achats enregistrés')} value={formatNumber(salesSummary.totalPurchases)} icon={ShoppingBag} foot={t('Tous les états')} />
                <StatCard label={t('Paiements confirmés')} value={formatNumber(salesSummary.paidCount)} icon={CheckCircle2} tone="primary" foot={t('Confirmés côté serveur')} />
                <StatCard label={t('En attente')} value={formatNumber(salesSummary.pendingCount)} icon={Wallet} foot={t('Non comptés comme encaissés')} />
                <StatCard label={t('Échecs')} value={formatNumber(salesSummary.failedCount)} icon={FileText} foot={t('Transactions non abouties')} />
              </div>
              {salesSummary.byCurrency.length > 0 ? salesSummary.byCurrency.map((amounts) => <div key={amounts.currency} className="grid grid-3">
                <StatCard label={`${t('Crédité à l’établissement')} · ${amounts.currency}`}
                  value={formatMinor(amounts.paidPrincipalMinor, amounts.currency, amounts.decimals)} icon={Wallet} tone="primary"
                  foot={`${formatNumber(amounts.paidCount)} ${t('paiement(s) confirmé(s)')}`} />
                <StatCard label={`${t('Total payé par les acheteurs')} · ${amounts.currency}`}
                  value={formatMinor(amounts.paidChargedMinor, amounts.currency, amounts.decimals)} icon={ShoppingBag}
                  foot={t('Frais de paiement inclus')} />
                <StatCard label={`${t('Frais de paiement')} · ${amounts.currency}`}
                  value={formatMinor(amounts.paidFeesMinor, amounts.currency, amounts.decimals)} icon={Wallet}
                  foot={t('Écart entre le total facturé et le principal')} />
              </div>) : <p className="small muted">{t('Aucun montant ne peut être agrégé avant le premier achat.')}</p>}
            </>}
          </Card>

          {salesSummary && <Card className="card-pad stack gap-10">
            <div><h3>{t('Élèves et étudiants bénéficiaires')}</h3>
              <p className="small muted">{t('Le bénéficiaire est l’élève choisi au moment de l’achat, distinct du compte parent acheteur.')}</p></div>
            {salesStudents.length ? <div className="stack gap-4">{salesStudents.map((student) => <div key={`${student.studentId}-${student.currency}`} className="resource-sale-row">
              <div className="grow"><strong>{student.studentName}</strong>
                <div className="tiny muted">{formatDate(student.latestAt)} · {student.currency}</div>
              </div>
              <div className="stack gap-4" style={{ textAlign: 'right' }}>
                <Badge tone={student.paidCount ? 'success' : 'warning'}>{student.paidCount}/{student.purchaseCount} {t('confirmé(s)')}</Badge>
                <strong className="small">{formatMinor(student.paidPrincipalMinor, student.currency, student.decimals)}</strong>
                <span className="tiny muted">{t('Crédit établissement')}</span>
              </div>
            </div>)}</div> : <EmptyState icon={BookOpen} title={t('Aucun bénéficiaire enregistré')} description={t('Les élèves concernés apparaîtront après un achat associé à leur dossier.')} />}
            {salesSummary.unassignedBeneficiaryCount > 0 && <p className="tiny muted" role="status">
              {formatNumber(salesSummary.unassignedBeneficiaryCount)} {t('achat(s) n’ont pas de bénéficiaire associé dans les données disponibles.')}
            </p>}
          </Card>}

          {salesSummary && <Card className="card-pad stack gap-10">
            <div><h3>{t('Détail par support et transaction')}</h3>
              <p className="small muted">{t('Le principal correspond au crédit de l’établissement. Le montant facturé inclut les frais Mobile Money.')}</p></div>
            {!salesItems.length ? <EmptyState icon={ShoppingBag} title={t('Aucun achat enregistré')} />
              : <div className="stack gap-4">{salesItems.map((sale) => {
                const paid = sale.status === 'paye';
                const feeMinor = Math.max(0, sale.chargedMinor - sale.amountMinor);
                return <article key={sale.id} className="resource-sale-row">
                  <div className="grow" style={{ minWidth: 0 }}>
                    <div className="row gap-8 wrap" style={{ alignItems: 'center' }}>
                      <strong>{sale.resourceTitle}</strong>
                      <Badge tone={paid ? 'success' : sale.status === 'en_attente' ? 'warning' : 'danger'}>{t(statusLabel(sale.status))}</Badge>
                    </div>
                    <div className="tiny muted">{sale.resourceFileName || t('Support non renseigné')} · {sale.reference}
                      {' · '}{new Date(sale.createdAt).toLocaleString(language === 'fr' ? 'fr-FR' : language)}</div>
                    <p className="small">{t('Acheteur')} : <strong>{sale.buyerName}</strong>
                      <span className="muted"> · {t(sale.buyerRole === 'parent' ? 'Parent' : 'Élève / étudiant')}
                        {sale.buyerEmail ? ` · ${sale.buyerEmail}` : ''}</span></p>
                    <p className="small">{t('Bénéficiaire')} : <strong>{sale.beneficiaryName || t('Non renseigné')}</strong>
                      {sale.buyerRole === 'parent' && sale.beneficiaryName && <span className="tiny muted"> · {t('acheté par le parent pour cet élève')}</span>}</p>
                    <p className="tiny muted">{t('Moyen de paiement')} : {sale.operator}
                      {sale.confirmedAt ? ` · ${t('Confirmé le')} ${new Date(sale.confirmedAt).toLocaleString(language === 'fr' ? 'fr-FR' : language)}` : ''}
                      {sale.emailDeliveryStatus ? ` · ${t('E-mail')} : ${t(statusLabel(sale.emailDeliveryStatus))}` : ''}</p>
                  </div>
                  <div className="stack gap-4 resource-sale-amounts">
                    <span className="tiny muted">{t(paid ? 'Crédité établissement' : 'Principal prévu')}</span>
                    <strong className="small">{formatMinor(sale.amountMinor, sale.currency, sale.decimals)}</strong>
                    <span className="tiny muted">{t(paid ? 'Total payé par l’acheteur' : sale.status === 'en_attente' ? 'Total à autoriser' : 'Total demandé')}</span>
                    <strong className="small">{formatMinor(sale.chargedMinor, sale.currency, sale.decimals)}</strong>
                    {feeMinor > 0 && <span className="tiny muted">{t(paid ? 'Frais inclus' : 'Frais estimés')} : {formatMinor(feeMinor, sale.currency, sale.decimals)}</span>}
                  </div>
                </article>;
              })}</div>}
            {salesQuery.hasNextPage && <div className="row" style={{ justifyContent: 'center' }}>
              <Button variant="secondary" loading={salesQuery.isFetchingNextPage} disabled={salesQuery.isFetchingNextPage}
                onClick={() => void salesQuery.fetchNextPage()}>{t('Charger les transactions suivantes')}</Button>
            </div>}
          </Card>}
        </div>}
      </> : <>
        {!shopContext.shopEnabled && <Card className="card-pad">
          <p role="status"><strong>{t('La boutique est temporairement désactivée.')}</strong></p>
          <p className="small muted">{t('Aucun nouvel achat n’est accepté. Vos achats déjà confirmés restent accessibles dans l’onglet Mes achats.')}</p>
        </Card>}
        <Card className="card-pad resource-buyer-note">
          <div className="row gap-10"><ShoppingBag size={19} /><strong>{t('Achat distinct pour chaque compte')}</strong></div>
          <p>{isParent
            ? t('L’achat est enregistré sur votre compte parent et n’ouvre pas automatiquement le document sur le compte propre de votre enfant ou étudiant.')
            : t('Vos achats sont attachés à votre compte étudiant et ne sont pas partagés automatiquement avec le compte d’un parent.')}</p>
        </Card>
        {isParent && <Card className="card-pad"><Field label={t('Choisir un enfant ou étudiant')}>
          <Select value={studentId} onChange={(event) => { setStudentId(event.target.value); setSelectedResource(''); setNotice(''); }}>
            <option value="">{t('Sélectionner…')}</option>{students.map((student) => <option key={student.id} value={student.id}>{student.name} · {t(KIND_LABELS[student.studentType] ?? student.studentType)}{student.level ? ` · ${student.level}` : ''}</option>)}
          </Select>
        </Field>
          {!students.length && <p className="small muted">{t('Aucun dossier actif n’est rattaché à ce compte parent.')}</p>}
        </Card>}
        {rdc && <Card className="card-pad"><p className="small"><strong>{t('Paiement par OPT Gateway')}</strong></p>
          <p className="small muted">{t('Pour la RDC, les achats se règlent par carte (USD ou CDF) ou par mobile money (CDF). Le document est débloqué après confirmation d’OPT Gateway.')}</p>
          {!shopContext.optgateway?.available && <p role="status" className="small">{t('Le paiement OPT Gateway n’est pas encore activé pour cet établissement.')}</p>}</Card>}
        {!rdc && !shopContext.operators.length && <Card className="card-pad"><p>{t('Le paiement Mobile Money n’est pas disponible pour la devise ou le pays de cet établissement.')}</p></Card>}
        {!rdc && !!shopContext.operators.length && <Card className="card-pad"><Field label={t('Opérateur Mobile Money')}>
          <Select value={operator} onChange={(event) => { setOperator(event.target.value); setSelectedResource(''); }}>
            {shopContext.operators.map((item) => <option key={item.code} value={item.code}>{item.label} · {item.code}</option>)}
          </Select>
        </Field>
          {!shopContext.onlineCollection && <p className="small muted">{t('Le paiement en ligne n’a pas été activé par l’établissement.')}</p>}
          {!shopContext.paymentReady && <p className="small muted">{t(shopContext.paymentReason || 'Le paiement Monerails est temporairement indisponible.')}</p>}
        </Card>}
        <div className="row gap-8 wrap resource-tabs" role="tablist" aria-label={t('Boutique et achats')}>
          {([['catalogue','Catalogue'],['achats','Mes achats']] as const).map(([key,label]) => <Button key={key} role="tab" aria-selected={buyerTab === key} disabled={key === 'catalogue' && !shopContext.shopEnabled} variant={buyerTab === key ? 'primary' : 'secondary'} onClick={() => setBuyerTab(key)}>{t(label)}</Button>)}
        </div>
        {notice && <p role="status" className="success-text">{notice}</p>}{error && <p role="alert" className="error-text">{error}</p>}
        {buyerTab === 'catalogue' && <>
          {resourcesQuery.isLoading && <Card className="card-pad"><p>{t('Chargement des ressources…')}</p></Card>}
          {resourcesQuery.isError && <Card className="card-pad"><EmptyState icon={BookOpen} title={t('Catalogue indisponible')} description={t('Impossible de charger les documents pour le moment.')} /></Card>}
          {!resourcesQuery.isLoading && !resourcesQuery.isError && !resources.length && <Card className="card-pad"><EmptyState icon={FileText} title={t('Aucun document pour ce niveau')} description={t('Les documents disponibles pour ce niveau apparaîtront ici.')} /></Card>}
          <div className="stack gap-12">{resources.map((resource) => <Card key={resource.id} className="resource-card">
            <div className="row gap-12 wrap" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
              <div className="grow"><div className="row gap-8 wrap"><FileText size={20} /><h2>{resource.title}</h2></div>
                {resource.description && <p>{resource.description}</p>}
                <p className="tiny muted">{resource.fileName} · {Math.max(1, Math.ceil(resource.size / 1024))} Ko</p>
                <div className="row gap-6 wrap">{resource.targets.map((level) => <Badge key={level.id}>{targetName(level)}</Badge>)}</div>
              </div>
              <div className="stack gap-8 resource-purchase-action"><strong className="resource-price">{formatMinor(resource.priceMinor, resource.currency, decimals)}</strong>
                {resource.purchase?.status === 'paye' ? <><Badge tone="success">{t('Déjà acheté par ce compte')}</Badge><a className="btn btn-secondary" href={`/api/resource-shop/resources/${encodeURIComponent(resource.id)}/download`}><ArrowDownToLine size={16} />{t('Télécharger')}</a></>
                  : resource.purchase?.status === 'en_attente' ? <><Badge tone="warning">{t('Paiement en attente')}</Badge>
                    {resource.purchase.checkoutUrl && <Button onClick={() => { const url = safeCheckoutUrl(resource.purchase?.checkoutUrl); if (url) { preserveAuthForNextNavigation(); window.location.assign(url); } }}>{t('Reprendre le paiement')}</Button>}
                    <Button variant="ghost" loading={verifyPurchase.isPending} onClick={() => verifyPurchase.mutate(resource.purchase!.reference)}>{resource.purchase?.operator === 'OPT' ? t('Vérifier mon paiement') : t('Vérifier auprès de Monerails')}</Button></>
                    : <Button variant="primary" icon={ShoppingBag} disabled={!shopContext.onlineCollection || (rdc ? !shopContext.optgateway?.available : (!shopContext.paymentReady || !shopContext.operators.length)) || (isParent && !studentId)} loading={startPurchase.isPending && startPurchase.variables?.id === resource.id}
                      onClick={() => { setSelectedResource(resource.id); setNotice(''); setError(''); }}>
                      {selectedResource === resource.id ? t('Actualiser le devis') : t('Acheter ce document')}
                    </Button>}
              </div>
            </div>
            {rdc && selectedResource === resource.id && !resource.purchase && <div className="resource-quote">
              <OptgatewayBuy resourceId={resource.id} studentId={isParent ? studentId : ''} isParent={isParent} onChanged={invalidateBuyer} />
            </div>}
            {!rdc && selectedResource === resource.id && !resource.purchase && <div className="resource-quote">
              {quote.isLoading && <p className="small muted">{t('Calcul du total Mobile Money…')}</p>}
              {quote.isError && <p role="alert" className="error-text">{quote.error instanceof ApiError ? t(quote.error.message) : t('Devis indisponible.')}</p>}
              {quote.data && <>
                <div className="row gap-8 wrap"><span>{t('Prix du document')} : <strong>{formatMinor(quote.data.principalMinor, quote.data.currency, decimals)}</strong></span>
                  <span>{t('Frais estimés')} : {formatMinor(quote.data.surchargeMinor, quote.data.currency, decimals)}</span>
                  <span>{t('Total à autoriser')} : <strong>{formatMinor(quote.data.totalMinor, quote.data.currency, decimals)}</strong></span></div>
                <p className="tiny muted">{t('Le document reste verrouillé jusqu’à la confirmation serveur de Monerails.')}</p>
                <Button variant="primary" icon={ShoppingBag} loading={startPurchase.isPending}
                  onClick={() => startPurchase.mutate({ id: resource.id })}>{t('Confirmer et ouvrir Monerails')}</Button>
              </>}
            </div>}
          </Card>)}</div>
        </>}
        {buyerTab === 'achats' && <Card className="card-pad">
          <div className="row gap-10" style={{ justifyContent: 'space-between' }}><h2>{t('Mes achats')}</h2><Button variant="ghost" icon={RefreshCw} onClick={() => void purchasesQuery.refetch()}>{t('Actualiser')}</Button></div>
          {purchasesQuery.isLoading ? <p>{t('Chargement des achats…')}</p> : purchasesQuery.isError ? <p role="alert">{t('Impossible de charger vos achats.')}</p>
            : !purchases.length ? <EmptyState icon={ShoppingBag} title={t('Aucun achat enregistré')} description={t('Vos documents payés apparaîtront ici.')} />
              : <div className="stack gap-10">{purchases.map((purchase) => {
                const isReceiptOpen = openReceiptId === purchase.id;
                const receiptData: ReceiptDocumentData = {
                  number: purchase.reference, kind: 'resource', label: purchase.title,
                  studentName: purchase.studentName, buyerName: purchase.buyerName,
                  amountMinor: purchase.amountMinor,
                  feeMinor: Math.max(0, purchase.chargedMinor - purchase.amountMinor),
                  totalMinor: purchase.chargedMinor, currency: purchase.currency,
                  method: `Mobile Money · ${purchase.operator}`, status: purchase.status,
                  issuedAt: purchase.confirmedAt, schoolName: shopContext?.school.name || 'Établissement',
                  verificationToken: purchase.verificationToken || '',
                };
                return <article key={purchase.id} className="resource-purchase-entry">
                  <div className="resource-purchase-row">
                    <div className="grow"><strong>{purchase.title}</strong><div className="tiny muted">{purchase.fileName} · {purchase.reference} · {new Date(purchase.createdAt).toLocaleDateString(language === 'fr' ? 'fr-FR' : language)}</div>
                      <div className="row gap-8 wrap mt-4"><Badge tone={purchase.status === 'paye' ? 'success' : purchase.status === 'en_attente' ? 'warning' : 'danger'}>{t(statusLabel(purchase.status))}</Badge>
                        <span className="small">{formatMinor(purchase.status === 'paye' ? purchase.chargedMinor : purchase.amountMinor, purchase.currency, decimals)}</span>{purchase.status === 'paye' && purchase.emailDeliveryStatus && <span className="tiny muted">{t('E-mail :')} {t(statusLabel(purchase.emailDeliveryStatus))}</span>}</div>
                    </div>
                    <div className="row gap-6 wrap">{purchase.status === 'paye' && <>
                      <a className="btn btn-secondary" href={`/api/resource-shop/resources/${encodeURIComponent(purchase.resourceId)}/download`}><ArrowDownToLine size={16} />{t('Télécharger')}</a>
                      <Button size="sm" variant="secondary" icon={FileCheck2} aria-expanded={isReceiptOpen}
                        onClick={() => setOpenReceiptId(isReceiptOpen ? null : purchase.id)}>{isReceiptOpen ? t('Masquer le reçu') : t('Voir / imprimer le reçu')}</Button>
                      <Button size="sm" variant="ghost" icon={Mail} loading={resendEmail.isPending && resendEmail.variables === purchase.reference} onClick={() => resendEmail.mutate(purchase.reference)}>{t('Envoyer un lien')}</Button>
                    </>}
                      {purchase.status === 'en_attente' && <>
                        {purchase.checkoutUrl && <Button size="sm" onClick={() => { const url = safeCheckoutUrl(purchase.checkoutUrl); if (url) { preserveAuthForNextNavigation(); window.location.assign(url); } }}>{t('Reprendre')}</Button>}
                        <Button size="sm" variant="ghost" icon={CheckCircle2} loading={verifyPurchase.isPending && verifyPurchase.variables === purchase.reference} onClick={() => verifyPurchase.mutate(purchase.reference)}>{t('Vérifier')}</Button>
                        {!purchase.checkoutUrl && <Button size="sm" variant="ghost" loading={startPurchase.isPending} onClick={() => startPurchase.mutate({ id: purchase.reference, resume: true })}>{t('Récupérer la session')}</Button>}
                      </>}
                    </div>
                  </div>
                  {purchase.status === 'paye' && isReceiptOpen && purchase.verificationToken && <ReceiptDocument receipt={receiptData} />}
                </article>;
              })}</div>}
          <p className="tiny muted mt-12">{t('Le lien sécurisé e-mail expire sous sept jours. Vos achats payés restent accessibles ici avec votre compte.')}</p>
        </Card>}
      </>}
    </>}
  </div>;
}
