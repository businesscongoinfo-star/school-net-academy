import { useLanguage as useLanguageForStaticUI, translate as translateStaticUI } from '../lib/language';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Building2, Plus, CheckCircle2, ArrowRightLeft, Trash2, GraduationCap, Users, Wallet, Info, ExternalLink, Mail, ShieldCheck,
} from 'lucide-react';
import { del, get, post, ApiError } from '../lib/api';
import {
  Badge, Button, Card, EmptyState, Field, Input, PageHeader, Select, StatCard, TableSkeleton,
} from '../components/ui';
import { Modal } from '../components/overlays';
import { useToast } from '../components/toast';
import { useAuth } from '../lib/auth';
import { StaticText } from '../components/static-text';
import { INSTITUTION_TYPE_OPTIONS, institutionTypeLabel } from '../lib/institution-types';


/**
 * Établissements du compte.
 *
 * Une direction peut tenir plusieurs établissements avec un seul compte :
 * l'école et son collège, deux campus, une école et une université. Chaque
 * établissement garde ses élèves, ses classes, son personnel et ses paiements.
 * Changer d'établissement ne déplace rien : on change de point de vue.
 */
type School = {
  id: string; name: string; kind: string; institutionType?: string;
  country: string; countryCode: string; currency: string;
  email: string | null; phone: string | null; city: string | null;
  status: string; plan: string | null; trialEndsAt: string | null; createdAt: string;
  active: boolean; owned: boolean;
  access: { status: string; blocked: boolean; daysLeft: number | null };
  counts: { students: number; classes: number; teachers: number; payments: number };
};

type SchoolsResponse = {
  items: School[];
  active: string | null;
  canAdd: boolean;
  limit: number;
  total: number;
};

const KIND_LABEL: Record<string, string> = {
  ecole: 'École',
  universite: 'Université',
  mixte: 'École & université',
};

const ACCESS_LABEL: Record<string, string> = {
  actif: 'Abonnement actif',
  essai: 'Essai gratuit',
  essai_expire: 'Essai terminé',
  suspendu: 'Suspendu',
  expire: 'Abonnement expiré',
};

const emptyForm = {
  name: '', kind: 'ecole', institutionType: 'ecole', country: 'Congo', countryCode: 'CG', currency: 'XAF',
  city: '', phone: '', email: '',
};

export function Schools() {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(__snaLanguage, text);
  const { user, refresh } = useAuth();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [closureTarget, setClosureTarget] = useState<School | null>(null);
  const [closureAction, setClosureAction] = useState<'request' | 'remove-empty'>('request');
  const [closureReason, setClosureReason] = useState('');
  const [closureChallenge, setClosureChallenge] = useState<{ ticket: string; emailHint: string } | null>(null);
  const [closureCode, setClosureCode] = useState('');
  const [closurePending, setClosurePending] = useState<'send' | 'confirm' | null>(null);

  const schools = useQuery({
    queryKey: ['schools', 'mine'],
    queryFn: () => get<SchoolsResponse>('/schools/mine'),
  });

  const isAdmin = user?.role === 'admin';

  const open = useMutation({
    mutationFn: (id: string) => post<{ school: { name: string } }>(`/schools/${id}/activate`, {}),
    onMutate: (id) => setPendingId(id),
    onSuccess: async (data) => {
      await refresh();
      await queryClient.invalidateQueries();
      toast.success(`Vous travaillez maintenant sur ${data.school.name}.`);
    },
    onError: (error) => toast.error(error instanceof ApiError ? error.message : "Le changement d'établissement a échoué."),
    onSettled: () => setPendingId(null),
  });

  const create = useMutation({
    mutationFn: () => post<{ school: School | null }>('/schools', {
      ...form,
      city: form.city.trim() || null,
      phone: form.phone.trim() || null,
      email: form.email.trim() || null,
    }),
    onSuccess: async (data) => {
      setAdding(false);
      setForm(emptyForm);
      await queryClient.invalidateQueries({ queryKey: ['schools', 'mine'] });
      toast.success(`${data.school?.name ?? 'Établissement'} est créé. Ouvrez-le pour y travailler.`);
    },
    onError: (error) => toast.error(error instanceof ApiError ? error.message : "La création de l'établissement a échoué."),
  });

  function beginClosure(action: 'request' | 'remove-empty', school: School) {
    setClosureTarget(school);
    setClosureAction(action);
    setClosureReason('');
    setClosureChallenge(null);
    setClosureCode('');
  }

  function closeClosureDialog(force = false) {
    if (closurePending && !force) return;
    setClosureTarget(null);
    setClosureChallenge(null);
    setClosureReason('');
    setClosureCode('');
  }

  async function sendClosureCode() {
    if (!closureTarget) return;
    setClosurePending('send');
    try {
      const result = await post<{ ticket: string; emailHint: string }>(
        `/schools/${encodeURIComponent(closureTarget.id)}/closure-code`,
        { action: closureAction, reason: closureAction === 'request' ? closureReason.trim() : undefined },
      );
      setClosureChallenge({ ticket: result.ticket, emailHint: result.emailHint });
      setClosureCode('');
      toast.success('Code de confirmation envoyé', `Vérifiez ${result.emailHint}.`);
    } catch (error) {
      toast.error(error instanceof ApiError ? error.message : 'Impossible d’envoyer le code de confirmation.');
    } finally {
      setClosurePending(null);
    }
  }

  async function confirmClosure() {
    if (!closureTarget || !closureChallenge) return;
    setClosurePending('confirm');
    try {
      if (closureAction === 'remove-empty') {
        await del<{ ok: boolean }>(`/schools/${encodeURIComponent(closureTarget.id)}`, {
          ticket: closureChallenge.ticket, code: closureCode.trim(),
        });
        await queryClient.invalidateQueries({ queryKey: ['schools', 'mine'] });
        toast.success('Établissement vide retiré après vérification e-mail.');
      } else {
        const result = await post<{ request: { reference: string } }>(
          `/schools/${encodeURIComponent(closureTarget.id)}/closure-request`,
          { ticket: closureChallenge.ticket, code: closureCode.trim(), reason: closureReason.trim() },
        );
        toast.success('Demande de résiliation transmise', `Référence ${result.request.reference}. L’établissement reste accessible pendant son traitement.`);
      }
      closeClosureDialog(true);
    } catch (error) {
      toast.error(error instanceof ApiError ? error.message : 'La confirmation a échoué. Vérifiez le code et réessayez.');
    } finally {
      setClosurePending(null);
    }
  }

  const items = schools.data?.items ?? [];
  const totals = items.reduce(
    (acc, item) => ({
      students: acc.students + item.counts.students,
      classes: acc.classes + item.counts.classes,
      teachers: acc.teachers + item.counts.teachers,
    }),
    { students: 0, classes: 0, teachers: 0 },
  );

  return (
    <>
      <PageHeader
        title={__snaT("Établissements")}
        subtitle="Les établissements gérés par votre compte, avec leurs effectifs réels."
        actions={isAdmin && (
          <Button variant="primary" icon={Plus} onClick={() => setAdding(true)} disabled={!schools.data?.canAdd}>
            Ajouter un établissement
          </Button>
        )}
      />

      {items.length > 1 && (
        <div className="stats-grid" style={{ marginBottom: 16 }}>
          <StatCard label={__snaT("Établissements")} value={items.length} icon={Building2} tone="primary" />
          <StatCard label="Élèves (tous)" value={totals.students} icon={GraduationCap} tone="info" />
          <StatCard label="Classes (toutes)" value={totals.classes} icon={Users} tone="violet" />
          <StatCard label="Enseignants (tous)" value={totals.teachers} icon={Wallet} tone="info" />
        </div>
      )}

      {schools.isLoading ? (
        <Card><TableSkeleton rows={3} /></Card>
      ) : schools.isError ? (
        <Card>
          <EmptyState
            icon={Building2}
            title="Impossible de charger vos établissements"
            description={__snaT("Vérifiez votre connexion puis réessayez.")}
            action={<Button onClick={() => schools.refetch()}>{__snaT("Réessayer")}</Button>}
          />
        </Card>
      ) : (
        <div className="stack gap-12">
          {items.map((school) => (
            <Card key={school.id} className="card-pad">
              <div className="row gap-12 wrap" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
                <div className="row gap-12" style={{ alignItems: 'flex-start', minWidth: 0 }}>
                  <span className="empty-icon" style={{ margin: 0 }}><Building2 size={18} /></span>
                  <div style={{ minWidth: 0 }}>
                    <div className="row gap-8 wrap" style={{ alignItems: 'center' }}>
                      <strong>{school.name}</strong>
                      {school.active && <Badge tone="info">Établissement courant</Badge>}
                      {!school.access.blocked
                        ? <Badge tone="info">{ACCESS_LABEL[school.access.status] ?? school.access.status}</Badge>
                        : <Badge tone="danger">{ACCESS_LABEL[school.access.status] ?? school.access.status}</Badge>}
                    </div>
                    <p className="small muted" style={{ marginTop: 4 }}>
                      {__snaT(institutionTypeLabel(school.institutionType))} · {KIND_LABEL[school.kind] ?? school.kind}
                      {school.city ? ` · ${school.city}` : ''} · {school.country}
                      {' · '}
                      {school.counts.students} élève(s), {school.counts.classes} classe(s), {school.counts.teachers} enseignant(s)
                    </p>
                    {school.access.blocked && (
                      <p className="small" style={{ marginTop: 4, color: 'var(--danger, #dc2626)' }}>
                        L'accès est bloqué pour cet établissement : ouvrez Abonnement pour le réactiver.
                        Les données restent enregistrées.
                      </p>
                    )}
                  </div>
                </div>
                <div className="row gap-8 wrap">
                  <a className="btn btn-secondary" href={`/ecoles/${school.id}`} target="_blank" rel="noreferrer">
                    <ExternalLink size={15} /> Fiche publique
                  </a>
                  {!school.active && (
                    <Button
                      icon={ArrowRightLeft}
                      loading={open.isPending && pendingId === school.id}
                      onClick={() => open.mutate(school.id)}
                    >{<StaticText source={"Ouvrir"} />}</Button>
                  )}
                  {school.active && <Button variant="ghost" icon={CheckCircle2} disabled>Vous y travaillez</Button>}
                  {isAdmin && school.owned && (
                    <Button variant="secondary" icon={Mail} onClick={() => beginClosure('request', school)}>
                      Demander la résiliation
                    </Button>
                  )}
                  {isAdmin && !school.active && school.owned
                    && school.counts.students + school.counts.classes + school.counts.teachers + school.counts.payments === 0 && (
                    <Button variant="ghost" icon={Trash2} onClick={() => beginClosure('remove-empty', school)}>
                      Retirer l’espace vide
                    </Button>
                  )}
                </div>
              </div>
            </Card>
          ))}

          {!items.length && (
            <Card>
              <EmptyState
                icon={Building2}
                title="Aucun établissement rattaché"
                description="Vos données sont conservées : le rattachement du compte à son établissement est réparé automatiquement. Contactez le support depuis Paramètres si l'écran reste vide."
              />
            </Card>
          )}

          <Card className="card-pad">
            <div className="row gap-10" style={{ alignItems: 'flex-start' }}>
              <Info size={16} style={{ marginTop: 2 }} />
              <p className="small muted" style={{ margin: 0 }}>
                Ajouter un établissement crée un espace <strong>vide</strong> : rien n'est copié ni supprimé.
                Chaque établissement garde ses élèves, ses classes, son personnel et ses paiements.
                Vous pouvez revenir à tout moment sur votre établissement d'origine depuis cette page.
              </p>
            </div>
          </Card>
        </div>
      )}

      <Modal
        open={adding}
        onClose={() => setAdding(false)}
        title="Ajouter un établissement"
        description="Un nouvel espace, rattaché à votre compte, avec son propre personnel et ses propres élèves."
        footer={(
          <>
            <Button variant="ghost" onClick={() => setAdding(false)}>{__snaT("Annuler")}</Button>
            <Button variant="primary" icon={Plus} loading={create.isPending} onClick={() => create.mutate()}>
              Créer l'établissement
            </Button>
          </>
        )}
      >
        <Field label={__snaT("Nom de l'établissement")} required>
          <Input
            value={form.name}
            onChange={(event) => setForm({ ...form, name: event.target.value })}
            placeholder="Ex. Complexe scolaire Les Palmiers"
          />
        </Field>
        <Field label={__snaT("Périmètre pédagogique")}>
          <Select value={form.kind} onChange={(event) => setForm({ ...form, kind: event.target.value })}>
            <option value="ecole">École</option>
            <option value="universite">{<StaticText source={"Université"} />}</option>
            <option value="mixte">{<StaticText source={"École & université"} />}</option>
          </Select>
        </Field>
        <Field
          label={__snaT("Type précis d’établissement")}
          hint={__snaT("Catégorie descriptive affichée dans l’annuaire public.")}
        >
          <Select value={form.institutionType} onChange={(event) => setForm({ ...form, institutionType: event.target.value })}>
            {INSTITUTION_TYPE_OPTIONS.map((option) => (
              <option key={option.id} value={option.id}>{__snaT(option.label)}</option>
            ))}
          </Select>
        </Field>
        <Field label={__snaT("Pays")} required>
          <Input value={form.country} onChange={(event) => setForm({ ...form, country: event.target.value })} />
        </Field>
        <div className="grid-2 gap-12">
          <Field label="Code pays" hint="Ex. CG">
            <Input
              value={form.countryCode}
              maxLength={3}
              onChange={(event) => setForm({ ...form, countryCode: event.target.value.toUpperCase() })}
            />
          </Field>
          <Field label={__snaT("Devise")} hint="Ex. XAF">
            <Input
              value={form.currency}
              maxLength={3}
              onChange={(event) => setForm({ ...form, currency: event.target.value.toUpperCase() })}
            />
          </Field>
        </div>
        <Field label={__snaT("Ville")}>
          <Input value={form.city} onChange={(event) => setForm({ ...form, city: event.target.value })} placeholder="Ex. Brazzaville" data-sna-i18n-placeholder={"Ex. Brazzaville"} />
        </Field>
        <Field label={__snaT("Téléphone")}>
          <Input value={form.phone} onChange={(event) => setForm({ ...form, phone: event.target.value })} placeholder="+242 …" />
        </Field>
        <Field label="E-mail de l'établissement" hint="Vide = votre adresse de compte.">
          <Input type="email" value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} />
        </Field>
      </Modal>

      <Modal
        open={Boolean(closureTarget)}
        onClose={closeClosureDialog}
        title={closureAction === 'request' ? 'Demander la résiliation' : 'Retirer un établissement vide'}
        description={closureAction === 'request'
          ? 'Un code envoyé par e-mail est obligatoire. La demande sera transmise au support ; l’accès et les données restent en place jusqu’à son traitement.'
          : 'Un code envoyé par e-mail est obligatoire. La suppression ne concerne que cet espace vide et sera définitive.'}
        footer={(
          <>
            <Button variant="ghost" disabled={Boolean(closurePending)} onClick={() => closeClosureDialog()}>{__snaT("Annuler")}</Button>
            {!closureChallenge ? (
              <Button variant="primary" icon={Mail} loading={closurePending === 'send'} disabled={Boolean(closurePending)} onClick={sendClosureCode}>
                Envoyer le code
              </Button>
            ) : (
              <Button variant={closureAction === 'remove-empty' ? 'danger' : 'primary'} icon={ShieldCheck}
                loading={closurePending === 'confirm'} disabled={closureCode.trim().length !== 6 || Boolean(closurePending)}
                onClick={confirmClosure}>
                {closureAction === 'request' ? 'Confirmer la demande' : 'Confirmer le retrait'}
              </Button>
            )}
          </>
        )}
      >
        {closureTarget && (
          <div className="stack gap-14">
            <div className="callout info">
              <Mail size={16} />
              <div className="grow">
                <strong>{closureTarget.name}</strong>
                <p className="small">{closureChallenge
                  ? <>Un code à usage unique a été envoyé à <strong>{closureChallenge.emailHint}</strong>.</>
                  : 'Le code sera envoyé à l’adresse e-mail de votre compte direction.'}</p>
              </div>
            </div>
            {closureAction === 'request' && !closureChallenge && (
              <Field label="Motif (facultatif)">
                <Input value={closureReason} maxLength={1000} onChange={(event) => setClosureReason(event.target.value)} placeholder="Expliquez brièvement votre demande" />
              </Field>
            )}
            {closureChallenge && (
              <Field label="Code reçu par e-mail" htmlFor="school-closure-code">
                <div className="input-with-icon">
                  <ShieldCheck size={15} />
                  <Input id="school-closure-code" inputMode="numeric" autoComplete="one-time-code" autoFocus
                    value={closureCode} onChange={(event) => setClosureCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="123456" maxLength={6} />
                </div>
              </Field>
            )}
          </div>
        )}
      </Modal>
    </>
  );
}
