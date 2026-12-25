import { useLanguage as useLanguageForStaticUI, translate as translateStaticUI } from '../lib/language';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { QRCodeCanvas } from 'qrcode.react';
import {
  CalendarDays, CreditCard, Nfc, Printer, RefreshCw, SearchX, UserCheck, AlertTriangle, BadgeCheck, ScanLine, Copy,
  FileDown, ImageDown, Layers, Palette,
} from 'lucide-react';
import { get, post, patch, qs, ApiError } from '../lib/api';
import type { CardScanResult, CardsResponse, Meta, SchoolCard } from '../lib/types';
import { formatDate } from '../lib/format';
import { nfcAvailable, readNfcTag, writeNfcUrl } from '../lib/nfc';
import {
  Badge, Button, Card, EmptyState, Input, PageHeader, SearchInput, Select, StatCard, TableSkeleton,
} from '../components/ui';
import { Modal } from '../components/overlays';
import { CardPreview } from '../components/card-preview';
import { CardPrintSheet } from '../components/card-print-sheet';
import { downloadCardPng, downloadCardsPdf, downloadStackedCardPng, renderCard, type CardSide } from '../lib/card-export';
import { useDebounced } from '../lib/use-debounced';
import { usePermissions } from '../lib/permissions';
import { useAuth } from '../lib/auth';
import { ScanPanel } from '../components/scan-panel';
import { useToast } from '../components/toast';
import { StaticText } from '../components/static-text';
import { cardCollectionLabel, cardDocumentType } from '../lib/card-vocabulary';


export function Cards() {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(__snaLanguage, text);
  const toast = useToast();
  const { can, isAdmin } = usePermissions();
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const [classId, setClassId] = useState('');
  const [state, setState] = useState('');
  const [selected, setSelected] = useState<SchoolCard | null>(null);
  const [validityDraft, setValidityDraft] = useState({ validFrom: '', validUntil: '' });
  const [nfcBusy, setNfcBusy] = useState(false);
  const [nfcLinkPurpose, setNfcLinkPurpose] = useState<'verify' | 'attendance'>('verify');
  /** Cartes en cours d'impression (planche au format réel). */
  const [printing, setPrinting] = useState<{ cards: SchoolCard[]; mode: 'sheet' | 'card' } | null>(null);
  const [exporting, setExporting] = useState<'pdf' | 'png' | null>(null);
  const qrRef = useRef<HTMLCanvasElement>(null);

  const meta = useQuery({ queryKey: ['meta'], queryFn: () => get<Meta>('/meta') });

  const searchTerm = useDebounced(search.trim());

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['cards', { search: searchTerm, classId, state }],
    queryFn: () => get<CardsResponse>(`/cards${qs({ search: searchTerm, classId, state })}`),
  });

  const items = data?.items ?? [];
  const stats = data?.stats;

  const filtered = useMemo(() => items, [items]);

  const selectedLive = useMemo(
    () => (selected ? items.find((item) => item.studentId === selected.studentId) ?? selected : null),
    [items, selected],
  );
  useEffect(() => {
    if (selectedLive) setValidityDraft({ validFrom: selectedLive.validFrom, validUntil: selectedLive.validUntil });
  }, [selectedLive?.studentId, selectedLive?.validFrom, selectedLive?.validUntil]);
  const tenantVocabulary = user?.tenant ? {
    institutionType: user.tenant.institutionType,
    institutionKind: user.tenant.kind,
  } : undefined;
  const tenantVocabularyIsAmbiguous = tenantVocabulary?.institutionType === 'groupe_mixte'
    || tenantVocabulary?.institutionKind === 'mixte';
  const collectionSource = selectedLive ?? filtered[0]
    ?? (tenantVocabularyIsAmbiguous ? undefined : tenantVocabulary);
  const collectionLabel = collectionSource
    ? cardCollectionLabel(cardDocumentType(collectionSource))
    : 'Cartes scolaires';

  const selectedNfcPath = nfcLinkPurpose === 'attendance'
    ? selectedLive?.signPath ?? null
    : selectedLive?.scanPath ?? null;
  const selectedNfcUrl = selectedNfcPath
    ? typeof window === 'undefined'
      ? selectedNfcPath
      : new URL(selectedNfcPath, window.location.origin).toString()
    : '';

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ['cards'] });
    queryClient.invalidateQueries({ queryKey: ['attendance'] });
    queryClient.invalidateQueries({ queryKey: ['dashboard'] });
  };

  const issue = useMutation({
    mutationFn: (studentId: string) => post<{ card: SchoolCard }>(`/cards/${studentId}/issue`),
    onSuccess: (result) => {
      invalidate();
      setSelected(result.card);
      toast.success('Nouvelle carte émise', `${result.card.firstName} ${result.card.lastName} · ${result.card.cardCode}`);
    },
    onError: (error: unknown) => toast.error('Émission impossible', error instanceof ApiError ? error.message : 'Réessayez.'),
  });

  const sign = useMutation({
    mutationFn: (studentId: string) => post<CardScanResult>(`/cards/${studentId}/sign`, { source: 'manuel' }),
    onSuccess: (result) => {
      invalidate();
      toast.success(
        result.alreadyMarked ? 'Présence déjà enregistrée' : 'Présence signée',
        `${result.card.firstName} ${result.card.lastName} · ${result.attendance?.status ?? 'present'}`,
      );
    },
    onError: (error: unknown) => toast.error('Pointage impossible', error instanceof ApiError ? error.message : 'Réessayez.'),
  });

  const updateValidity = useMutation({
    mutationFn: ({ studentId, validFrom, validUntil }: { studentId: string; validFrom: string; validUntil: string }) =>
      patch<{ card: SchoolCard }>(`/cards/${studentId}/validity`, { validFrom, validUntil }),
    onSuccess: ({ card }) => {
      invalidate();
      setSelected(card);
      toast.success('Validité mise à jour', `La carte de ${card.firstName} ${card.lastName} est valable du ${formatDate(card.validFrom)} au ${formatDate(card.validUntil)}.`);
    },
    onError: (error: unknown) => toast.error('Modification impossible', error instanceof ApiError ? error.message : 'Vérifiez les dates et réessayez.'),
  });

  async function linkNfc(card: SchoolCard) {
    setNfcBusy(true);
    try {
      const { promise } = readNfcTag();
      toast.info('Approchez le badge du téléphone', 'Lecture du numéro de série en cours…');
      const { value, serial } = await promise;
      const tag = serial ?? value;
      if (!tag) throw new Error('Badge non identifié.');
      await patch<{ card: SchoolCard }>(`/cards/${card.studentId}/nfc`, { nfcTag: tag });
      invalidate();
      toast.success('Badge associé', `${tag} est désormais lié à ${card.firstName} ${card.lastName}.`);
    } catch (error) {
      toast.error('Association NFC', (error as Error).message);
    } finally {
      setNfcBusy(false);
    }
  }

  async function writeNfc(card: SchoolCard, purpose: 'verify' | 'attendance' = 'verify') {
    const path = purpose === 'attendance' ? card.signPath : card.scanPath;
    if (!card.cardCode || !path) {
      toast.info('Carte à émettre', 'Émettez d’abord la carte pour créer son lien NFC.');
      return;
    }
    setNfcBusy(true);
    try {
      const url = new URL(path, window.location.origin).toString();
      await writeNfcUrl(url);
      toast.success(
        purpose === 'attendance' ? 'Badge de pointage programmé' : 'Badge de vérification programmé',
        purpose === 'attendance'
          ? 'Au scan, le personnel connecté ouvre le pointage « Présent ». Sans session, il devra d’abord se connecter.'
          : 'Au scan, la page affiche la carte authentifiée; le personnel connecté peut ensuite signer la présence.',
      );
    } catch (error) {
      toast.error('Écriture NFC', (error as Error).message);
    } finally {
      setNfcBusy(false);
    }
  }

  /** Liens à partager ou à encoder dans un QR / badge NFC. */
  async function copyCardLink(card: SchoolCard, purpose: 'verify' | 'attendance') {
    const path = purpose === 'attendance' ? card.signPath : card.scanPath;
    if (!card.cardCode || !path) {
      toast.info('Carte à émettre', 'Émettez d’abord la carte pour créer son lien.');
      return;
    }
    const url = new URL(path, window.location.origin).toString();
    try {
      await navigator.clipboard.writeText(url);
      toast.success('Lien copié', url);
    } catch {
      toast.info(purpose === 'attendance' ? 'Lien de pointage' : 'Lien de vérification', url);
    }
  }

  /**
   * Impression : on confie la sélection à une planche dédiée, aux dimensions
   * réelles des cartes. Le navigateur ne peut ainsi ni couper, ni décaler, ni
   * oublier le verso — et « Enregistrer au format PDF » y est proposé.
   */
  function printCards(list: SchoolCard[], mode: 'sheet' | 'card' = 'sheet') {
    if (!list.length) {
      toast.info('Aucune carte à imprimer', 'Sélectionnez un élève ou ajustez les filtres.');
      return;
    }
    setPrinting({ cards: list, mode });
  }

  async function exportPdf() {
    if (!selectedLive) return;
    setExporting('pdf');
    try {
      const qr = qrRef.current;
      const mask = { personal: !can('personal'), badge: !can('badge') };
      const front = await renderCard(selectedLive, 'front', qr, mask);
      const back = await renderCard(selectedLive, 'back', qr, mask);
      downloadCardsPdf([front, back], selectedLive);
      toast.success('PDF téléchargé', 'Recto et verso au format 85,6 × 54 mm, prêts à imprimer.');
    } catch (error) {
      toast.error('Export PDF impossible', (error as Error).message);
    } finally {
      setExporting(null);
    }
  }

  /** PNG : recto et verso réunis (par défaut), ou une seule face. */
  async function exportPng(choice: CardSide | 'both' = 'both') {
    if (!selectedLive) return;
    setExporting('png');
    try {
      const mask = { personal: !can('personal'), badge: !can('badge') };
      const sides: CardSide[] = choice === 'both' ? ['front', 'back'] : [choice];
      const canvases: HTMLCanvasElement[] = [];
      for (const side of sides) canvases.push(await renderCard(selectedLive, side, qrRef.current, mask));
      if (choice === 'both') {
        downloadStackedCardPng(canvases, selectedLive);
        toast.success('Image téléchargée', 'Recto et verso de la carte réunis dans un PNG 300 dpi.');
      } else {
        downloadCardPng(canvases[0], selectedLive, choice);
        toast.success('Image téléchargée', `${choice === 'front' ? 'Recto' : 'Verso'} de la carte en 300 dpi (PNG).`);
      }
    } catch (error) {
      toast.error('Export image impossible', (error as Error).message);
    } finally {
      setExporting(null);
    }
  }

  // Adresse encodée dans le QR : calculée seulement côté navigateur (le rendu
  // de contrôle s'exécute aussi hors DOM).
  const verifyUrl = useMemo(() => {
    const origin = typeof window === 'undefined' ? '' : window.location.origin;
    if (!selectedLive?.cardCode) return origin;
    return `${origin}/verifier/${encodeURIComponent(selectedLive.cardCode)}`;
  }, [selectedLive?.cardCode]);

  return (
    <>
      <PageHeader
        title={__snaT(collectionLabel)}
        subtitle={__snaT("Carte nominative avec QR code, code-barres et badge NFC pour signer les présences.")}
        actions={(
          <div className="row gap-8 wrap">
            {isAdmin && (
              <Link to="/app/parametres?section=etablissement" className="btn btn-secondary" title="Déposer le logo, la signature et le cachet de l'établissement">
                <Palette size={16} /> Logo & signature
              </Link>
            )}
            <Button
              variant="secondary"
              icon={Layers}
              onClick={() => printCards(filtered.slice(0, 60))}
              disabled={!filtered.length}
              title="Imprimer les cartes affichées, recto puis verso, au format réel"
            >
              Planche ({Math.min(filtered.length, 60)})
            </Button>
            <Button
              variant="secondary"
              icon={Printer}
              onClick={() => printCards(selectedLive ? [selectedLive] : [], 'card')}
              disabled={!selectedLive}
            >
              Imprimer la carte
            </Button>
          </div>
        )}
      />

      <div className="grid grid-4">
        <StatCard label="Cartes émises" icon={CreditCard} value={stats?.issued ?? 0} loading={isLoading}
          foot={<span>{stats?.total ?? 0} élèves & étudiants</span>} />
        <StatCard label="Badges NFC" icon={Nfc} tone="violet" value={stats?.nfc ?? 0} loading={isLoading}
          foot={<span>associés à un support physique</span>} />
        <StatCard label="Pointages du jour" icon={UserCheck} tone="info" value={stats?.scansToday ?? 0} loading={isLoading}
          foot={<span>{formatDate(data?.date ?? null)}</span>} />
        <StatCard label="Cartes à émettre" icon={AlertTriangle} tone="amber" value={stats?.missing ?? 0} loading={isLoading}
          foot={<span>générées automatiquement</span>} />
      </div>

      <div className="mt-16">
        <Card>
          <div className="card-body">
            <ScanPanel onScanned={(result) => setSelected(result.card)} />
          </div>
        </Card>
      </div>

      <div className="mt-16 cards-layout">
        <Card>
          <div className="card-head">
            <div>
              <h3>{<StaticText source={collectionLabel} />}</h3>
              <p className="card-sub">{filtered.length} carte(s) affichée(s)</p>
            </div>
            <Badge tone="neutral" dot>{data?.date ? formatDate(data.date) : '—'}</Badge>
          </div>
          <div className="card-body">
            <div className="filters-row">
              <SearchInput value={search} onChange={setSearch} placeholder="Nom, matricule ou code carte…" />
              <Select value={classId} onChange={(event) => setClassId(event.target.value)} aria-label={__snaT("Classe")}>
                <option value="">{<StaticText source={"Toutes les classes"} />}</option>
                {(meta.data?.classes ?? []).map((cls) => (
                  <option key={cls.id} value={cls.id}>{cls.name}</option>
                ))}
              </Select>
              <Select value={state} onChange={(event) => setState(event.target.value)} aria-label="État de la carte">
                <option value="">Toutes les cartes</option>
                <option value="issued">Émises</option>
                <option value="missing">À émettre</option>
                <option value="nfc">Avec badge NFC</option>
              </Select>
            </div>

            {isError && (
              <EmptyState
                icon={AlertTriangle}
                title="Les cartes n'ont pas pu être chargées"
                description={__snaT("Vérifiez votre connexion puis réessayez.")}
                action={<Button variant="primary" onClick={() => refetch()}>{__snaT("Réessayer")}</Button>}
              />
            )}

            {isLoading && <TableSkeleton rows={8} cols={4} />}

            {!isLoading && !isError && filtered.length === 0 && (
              <EmptyState
                icon={SearchX}
                title="Aucune carte"
                description={<StaticText source={"Aucun profil ne correspond à ces filtres. Les cartes sont créées automatiquement à l'inscription."} />}
              />
            )}

            {!isLoading && filtered.length > 0 && (
              <div className="card-list">
                {filtered.slice(0, 60).map((card) => (
                  <button
                    type="button"
                    key={card.studentId}
                    className={selectedLive?.studentId === card.studentId ? 'card-row active' : 'card-row'}
                    onClick={() => setSelected(card)}
                  >
                    <span className="card-row-avatar">{card.firstName[0]}{card.lastName[0]}</span>
                    <span className="grow" style={{ minWidth: 0 }}>
                      <span className="card-row-name truncate">{card.firstName} {card.lastName}</span>
                      <span className="card-row-sub truncate">
                        {card.matricule} · {card.className ?? card.programName ?? 'Sans classe'}
                      </span>
                    </span>
                    <span className="card-row-code">{card.cardCode ?? 'à émettre'}</span>
                    <span className="card-row-flags">
                      {card.nfcTag && <span className="flag nfc" title={card.nfcTag}><Nfc size={12} /></span>}
                      {card.cardCode && card.validityStatus === 'valid'
                        ? <span className="flag ok" title="Carte émise et valide"><BadgeCheck size={12} /></span>
                        : card.cardCode
                          ? <span className="flag warn" title={card.validityStatus === 'expired' ? 'Carte expirée' : 'Carte pas encore valide'}><AlertTriangle size={12} /></span>
                          : <span className="flag warn" title="Carte à émettre"><AlertTriangle size={12} /></span>}
                    </span>
                  </button>
                ))}
                {filtered.length > 60 && (
                  <div className="tiny muted" style={{ padding: '10px 4px' }}>
                    Affichage limité à 60 cartes — affinez la recherche pour trouver un élève précis.
                  </div>
                )}
              </div>
            )}
          </div>
        </Card>

        <div className="cards-preview">
          {selectedLive ? (
            <Card>
              <div className="card-head">
                <div>
                  <h3>Aperçu de la carte</h3>
                  <p className="card-sub">{selectedLive.firstName} {selectedLive.lastName} · {selectedLive.matricule}</p>
                </div>
                <Badge tone={!selectedLive.cardCode || selectedLive.validityStatus !== 'valid' ? 'warning' : 'success'} dot>
                  {!selectedLive.cardCode ? 'À émettre'
                    : selectedLive.validityStatus === 'expired' ? 'Expirée'
                      : selectedLive.validityStatus === 'not-yet-valid' ? 'Pas encore valide' : 'Valide'}
                </Badge>
              </div>
              <div className="card-body stack gap-12">
                <CardPreview card={selectedLive} />
                {selectedLive.cardCode ? (
                  <div className="stack gap-8" style={{ padding: 12, border: '1px solid var(--line)', borderRadius: 12, background: 'var(--surface-2)' }}>
                    <div>
                      <h4 style={{ margin: 0 }}>{<StaticText source={"Lien à inscrire sur le badge NFC"} />}</h4>
                      <p className="tiny muted" style={{ margin: '4px 0 0' }}>
                        {<StaticText source={"Choisissez le lien, copiez-le ou écrivez-le directement sur un badge avec un téléphone compatible."} />}
                      </p>
                    </div>
                    <label className="label" htmlFor="school-card-nfc-link-purpose">
                      {<StaticText source={"Action au scan du badge"} />}
                    </label>
                    <Select
                      id="school-card-nfc-link-purpose"
                      aria-label="Action au scan du badge NFC"
                      value={nfcLinkPurpose}
                      onChange={(event) => setNfcLinkPurpose(event.target.value as 'verify' | 'attendance')}
                    >
                      <option value="verify">Vérifier la carte scolaire</option>
                      <option value="attendance">Pointer « présent »</option>
                    </Select>
                    <Input
                      aria-label="Lien à encoder sur le badge NFC"
                      readOnly
                      value={selectedNfcUrl}
                      onFocus={(event) => event.currentTarget.select()}
                      style={{ fontFamily: 'var(--font-mono, monospace)', fontSize: 12 }}
                    />
                    <div className="grid grid-2" style={{ gap: 8 }}>
                      <Button variant="secondary" icon={Copy} onClick={() => copyCardLink(selectedLive, nfcLinkPurpose)}>
                        Copier le lien NFC
                      </Button>
                      {nfcAvailable() ? (
                        <Button variant="primary" icon={Nfc} onClick={() => writeNfc(selectedLive, nfcLinkPurpose)} disabled={nfcBusy}>
                          Écrire sur le badge NFC
                        </Button>
                      ) : (
                        <span className="tiny muted" style={{ alignSelf: 'center' }}>
                          L’écriture directe nécessite Chrome sur Android. Vous pouvez copier le lien ci-dessus.
                        </span>
                      )}
                    </div>
                    {nfcAvailable() && (
                      <Button variant="ghost" icon={ScanLine} onClick={() => linkNfc(selectedLive)} disabled={nfcBusy}>
                        Associer l’identifiant d’un badge existant
                      </Button>
                    )}
                  </div>
                ) : (
                  <div className="tiny muted" role="status">
                    Émettez d’abord la carte scolaire pour générer son lien NFC.
                  </div>
                )}
                <div className="stack gap-8">
                  <Button variant="primary" icon={UserCheck}
                    onClick={() => sign.mutate(selectedLive.studentId)}
                    disabled={sign.isPending || selectedLive.validityStatus !== 'valid'}>
                    Signer la présence
                  </Button>
                  <div className="grid grid-2" style={{ gap: 8 }}>
                    <Button variant="secondary" icon={Printer} onClick={() => printCards([selectedLive], 'card')}>{<StaticText source={"Imprimer"} />}</Button>
                    <Button
                      variant="secondary" icon={FileDown}
                      loading={exporting === 'pdf'} onClick={exportPdf}
                    >
                      Télécharger PDF
                    </Button>
                  </div>
                  <Button
                    variant="ghost" icon={ImageDown}
                    loading={exporting === 'png'} onClick={() => exportPng('both')}
                  >
                    Image recto et verso (PNG)
                  </Button>
                  <div className="grid grid-2" style={{ gap: 8 }}>
                    <Button variant="ghost" size="sm" icon={ImageDown} loading={exporting === 'png'} onClick={() => exportPng('front')}>PNG recto</Button>
                    <Button variant="ghost" size="sm" icon={ImageDown} loading={exporting === 'png'} onClick={() => exportPng('back')}>PNG verso</Button>
                  </div>
                  <Button variant="secondary" icon={RefreshCw}
                    onClick={() => issue.mutate(selectedLive.studentId)}
                    disabled={issue.isPending}>
                    {selectedLive.cardCode ? 'Réémettre (nouveau code)' : 'Émettre la carte'}
                  </Button>
                </div>
              </div>
            </Card>
          ) : (
            <Card>
              <div className="card-body">
                <EmptyState
                  icon={CreditCard}
                  title="Sélectionnez un élève"
                  description="Choisissez un élève dans la liste pour afficher sa carte, l'imprimer ou signer sa présence."
                />
              </div>
            </Card>
          )}
        </div>
      </div>

      <Modal
        open={Boolean(selectedLive)}
        onClose={() => setSelected(null)}
        title="Carte d'identité scolaire"
        description={selectedLive ? `${selectedLive.firstName} ${selectedLive.lastName} · ${selectedLive.className ?? selectedLive.programName ?? 'Sans classe'}` : undefined}
        wide
        footer={selectedLive ? (
          <>
            <Button variant="secondary" onClick={() => setSelected(null)}>{__snaT("Fermer")}</Button>
            <Button variant="secondary" icon={ImageDown} loading={exporting === 'png'} onClick={() => exportPng('both')}>PNG recto et verso</Button>
            <Button variant="secondary" icon={FileDown} loading={exporting === 'pdf'} onClick={exportPdf}>PDF</Button>
            <Button variant="secondary" icon={Printer} onClick={() => printCards([selectedLive], 'card')}>{__snaT("Imprimer")}</Button>
            <Button variant="primary" icon={UserCheck} onClick={() => sign.mutate(selectedLive.studentId)}
              disabled={sign.isPending || selectedLive.validityStatus !== 'valid'}>
              Signer la présence
            </Button>
          </>
        ) : undefined}
      >
        {selectedLive && (
          <div className="stack gap-16">
            <CardPreview card={selectedLive} />
            <div className="grid grid-2" style={{ gap: 12 }}>
              <InfoLine label="Matricule" value={selectedLive.matricule} />
              <InfoLine label="Code carte" value={can('badge') ? (selectedLive.cardCode ?? 'à émettre') : '•••'} />
              <InfoLine label="Classe / filière" value={selectedLive.className ?? selectedLive.programName ?? '—'} />
              <InfoLine label={__snaT("Année scolaire")} value={selectedLive.schoolYear} />
              <InfoLine label="Badge NFC" value={can('badge') ? (selectedLive.nfcTag ?? 'aucun') : '•••'} />
              <InfoLine label="Émise le" value={selectedLive.issuedAt ? formatDate(selectedLive.issuedAt) : '—'} />
              <InfoLine label={__snaT("Tuteur")} value={can('guardian') ? (selectedLive.guardianName ?? '—') : '•••'} />
              <InfoLine label={__snaT("Contact")} value={can('contact') ? (selectedLive.guardianPhone ?? '—') : '•••'} />
            </div>
            <div className="card-validity-editor">
              <div>
                <h4>Validité de la carte</h4>
                <p className="tiny muted">Dates enregistrées sur la carte et utilisées pour la vérification et le pointage.</p>
              </div>
              <div className="grid grid-2" style={{ gap: 10 }}>
                <label className="field">
                  <span className="label">Début de validité</span>
                  <Input type="date" value={validityDraft.validFrom}
                    onChange={(event) => setValidityDraft((draft) => ({ ...draft, validFrom: event.target.value }))}
                    disabled={!isAdmin || !selectedLive.cardCode} />
                </label>
                <label className="field">
                  <span className="label">Expiration</span>
                  <Input type="date" value={validityDraft.validUntil}
                    onChange={(event) => setValidityDraft((draft) => ({ ...draft, validUntil: event.target.value }))}
                    disabled={!isAdmin || !selectedLive.cardCode} />
                </label>
              </div>
              {isAdmin && (
                <Button variant="primary" size="sm" icon={CalendarDays}
                  loading={updateValidity.isPending}
                  disabled={!selectedLive.cardCode || !validityDraft.validFrom || !validityDraft.validUntil
                    || validityDraft.validFrom > validityDraft.validUntil
                    || (validityDraft.validFrom === selectedLive.validFrom && validityDraft.validUntil === selectedLive.validUntil)}
                  onClick={() => updateValidity.mutate({ studentId: selectedLive.studentId, ...validityDraft })}>
                  Enregistrer les dates
                </Button>
              )}
              {!selectedLive.cardCode && <p className="tiny muted">Émettez d’abord la carte pour pouvoir modifier ses dates.</p>}
            </div>
          </div>
        )}
      </Modal>

      {/* QR de la carte sélectionnée, rendu hors écran : il est réutilisé tel
          quel dans l'image et le PDF téléchargés. */}
      {selectedLive && (
        <div className="offscreen" aria-hidden style={{ position: 'fixed', left: -10000, top: 0 }}>
          <QRCodeCanvas ref={qrRef} value={verifyUrl} size={720} level="M" bgColor="#ffffff" fgColor="#081b17" marginSize={0} />
        </div>
      )}

      {printing && (
        <CardPrintSheet
          cards={printing.cards}
          mode={printing.mode}
          title={`${printing.cards[0]?.schoolName ?? ''} · ${printing.cards[0]
            ? __snaT(cardCollectionLabel(cardDocumentType(printing.cards[0])))
            : __snaT('Cartes scolaires')}`.trim()}
          onDone={() => setPrinting(null)}
        />
      )}
    </>
  );
}

function InfoLine({ label, value }: { label: string; value: string }) {
  return (
    <div className="info-line">
      <span className="tiny muted">{label}</span>
      <span className="strong">{value}</span>
    </div>
  );
}
