import { useLanguage as useLanguageForStaticUI, translate as translateStaticUI } from '../lib/language';
import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle, Banknote, CheckCircle2, CreditCard, Landmark, LockKeyhole, Receipt,
  ShieldCheck, Smartphone, Sparkles,
} from 'lucide-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { preserveAuthForNextNavigation, useAuth } from '../lib/auth';
import { ApiError, get, post } from '../lib/api';
import { Badge, Button, Card, EmptyState, Field, Input, PageHeader, SkeletonLine, TableSkeleton } from '../components/ui';
import { useToast } from '../components/toast';
import { MonerailsCoverage } from '../components/monerails-coverage';
import { formatCurrency } from '../lib/countries';
import { formatDate, formatNumber } from '../lib/format';
import type { BillingResponse, Plan } from '../lib/types';
import { StaticText } from '../components/static-text';
import { contactHref, mergeContent, useSiteContent } from '../lib/content';


const METHODS = [
  { id: 'mobile_money', label: 'Mobile Money', hint: 'Paiement en ligne immédiat', icon: Smartphone },
  { id: 'carte', label: 'Carte bancaire', hint: 'Paiement en ligne immédiat', icon: CreditCard },
  { id: 'virement', label: 'Virement bancaire', hint: 'Activation après réception', icon: Landmark },
  { id: 'especes', label: 'Espèces / agence', hint: 'Activation après validation', icon: Banknote },
] as const;

const STATUS_LABEL: Record<string, string> = {
  essai: 'Essai gratuit',
  actif: 'Actif',
  essai_expire: 'Essai terminé',
  expire: 'Abonnement expiré',
  suspendu: 'Suspendu',
};

export function Billing() {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string, values?: Readonly<Record<string, string | number>>) => translateStaticUI(__snaLanguage, text, values);
  const { user, refresh } = useAuth();
  const { success: toastSuccess } = useToast();
  const queryClient = useQueryClient();
  const { data: siteContentData } = useSiteContent();
  const supportContact = mergeContent(siteContentData).secretariat;
  const supportHref = contactHref(supportContact, 'Offre Université School Net Academy');

  const { data, isLoading } = useQuery({
    queryKey: ['billing'],
    queryFn: () => get<BillingResponse>('/platform/billing'),
  });

  const [planId, setPlanId] = useState('pro');
  const [method, setMethod] = useState<(typeof METHODS)[number]['id']>('mobile_money');
  const [phone, setPhone] = useState(user?.phone ?? '');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const access = data?.access ?? user?.access ?? null;
  const blocked = Boolean(access?.blocked);
  const currency = data?.currency ?? data?.tenant?.currency ?? 'XAF';
  const currentSubscription = data?.currentSubscription ?? null;
  const hasActiveSubscription = Boolean(currentSubscription && !blocked && access?.status === 'actif');
  const teamUsage = data?.teamUsage ?? null;

  useEffect(() => {
    if (!data) return;
    const preferred = data.plans.find((plan) => plan.popular) ?? data.plans[0];
    setPlanId((current) => (preferred && !data.plans.some((plan) => plan.id === current) ? preferred.id : current));
  }, [data]);

  const selected = useMemo<Plan | null>(
    () => data?.plans.find((plan) => plan.id === planId) ?? null,
    [data, planId],
  );

  const priceOf = (plan: Plan) => plan.manualOnly ? 'Sur demande' : formatCurrency(
    plan.localPrice ?? plan.priceFcfa ?? 0,
    plan.localCurrency ?? currency,
  );

  const manualOnly = Boolean(selected?.manualOnly);
  // Le paiement en ligne de l'abonnement peut être coupé par la super-administration :
  // dans ce cas, seules les déclarations hors ligne restent proposées.
  const onlineSubscriptionAllowed = data?.paymentControls?.subscriptionOnline !== false;
  // Carte OPT Gateway : écoles de RDC uniquement, en USD ou en CDF (prix fournis par le serveur).
  const optCard = data?.optgatewayCard ?? null;
  const [optCurrency, setOptCurrency] = useState<'USD' | 'CDF'>('USD');
  // RDC : le paiement en ligne passe par OPT Gateway uniquement (carte, et mobile money en CDF).
  const methods = METHODS.filter((option) => {
    if (option.id === 'mobile_money' || option.id === 'carte') {
      if (!onlineSubscriptionAllowed) return false;
      if (optCard) return option.id === 'carte' ? optCard.methods.card : optCard.methods.mobile_money;
    }
    return true;
  });
  const effectiveMethod = methods.some((option) => option.id === method) ? method : (methods[0]?.id ?? 'virement');
  const usingOptCard = effectiveMethod === 'carte' && Boolean(optCard);
  const usingOptMobile = effectiveMethod === 'mobile_money' && Boolean(optCard);
  const online = effectiveMethod === 'mobile_money' || effectiveMethod === 'carte';

  async function pay() {
    setError(null);
    if (selected?.manualOnly) {
      setError('L’offre Université se souscrit sur demande. Contactez notre service pour l’activation manuelle.');
      return;
    }
    if (usingOptCard || usingOptMobile) {
      setPending(true);
      try {
        // Page hébergée OPT Gateway : on ne crée qu'une session (devise + prix) ; la page
        // propose elle-même carte, mobile money et autres moyens, et collecte le numéro si besoin.
        // Mobile Money est encaissé en CDF ; la carte suit la devise choisie.
        const result = await post<{ url: string; reference: string }>(
          '/platform/billing/checkout-optgateway',
          {
            plan: planId,
            currency: usingOptMobile ? 'CDF' : optCurrency,
            ...(phone.trim() ? { phone: phone.trim() } : {}),
          },
        );
        preserveAuthForNextNavigation();
        window.location.assign(result.url);
        return;
      } catch (err) {
        setError(err instanceof ApiError ? err.message : 'Ouverture du paiement en ligne impossible.');
      } finally {
        setPending(false);
      }
      return;
    }
    if (online) {
      setPending(true);
      try {
        // Paiement réel : on ouvre la page sécurisée Monerails (Mobile Money dans
        // tous les pays couverts + carte bancaire). L'abonnement s'active seul
        // dès la confirmation du prestataire, via le webhook signé.
        const result = await post<{ url: string; reference: string }>(
          '/platform/billing/checkout',
          { plan: planId, phone: phone.trim() || null },
        );
        preserveAuthForNextNavigation();
        window.location.assign(result.url);
        return;
      } catch (err) {
        setError(err instanceof ApiError ? err.message : 'Ouverture du paiement en ligne impossible.');
      } finally {
        setPending(false);
      }
      return;
    }
    setPending(true);
    try {
      // Règlement hors ligne : la demande part chez l'équipe (ticket), qui
      // vérifie l'encaissement puis active l'abonnement. Aucune activation
      // automatique sur simple déclaration.
      const result = await post<{ pending: boolean; reference: string }>(
        '/platform/billing/pay',
        { plan: planId, method: effectiveMethod, phone: phone.trim() || null },
      );
      setDone(result.reference);
      await refresh();
      await queryClient.invalidateQueries({ queryKey: ['billing'] });
      await queryClient.invalidateQueries({ queryKey: ['notifications'] });
      toastSuccess(`Demande envoyée — ticket ${result.reference}. Activation dès vérification.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Paiement impossible pour le moment.');
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="stack gap-20">
      <PageHeader
        title="Abonnement & facturation"
        subtitle={hasActiveSubscription
          ? 'Consultez la période de votre abonnement, sa date d’expiration et l’utilisation des comptes inclus.'
          : 'Gérez votre offre et retrouvez vos reçus. Les offres publiées peuvent être réglées en ligne selon votre pays ; l’offre Université se souscrit sur demande.'}
        actions={
          access && (
            <Badge tone={blocked ? 'danger' : access.status === 'essai' ? 'warning' : 'success'} dot>
              {__snaT(STATUS_LABEL[access.status] ?? access.status)}
              {access.status === 'essai' && access.daysLeft !== null ? ` · ${access.daysLeft} j restants` : ''}
            </Badge>
          )
        }
      />

      {blocked && (
        <div className="paywall">
          <div className="paywall-icon"><LockKeyhole size={20} /></div>
          <div className="grow">
            <strong>Votre accès est suspendu</strong>
            <p className="small">
              {access?.status === 'essai_expire'
                ? "Votre essai gratuit de 7 jours est terminé. Choisissez une offre ci-dessous pour retrouver immédiatement l'accès à toutes les données de votre établissement."
                : "Votre abonnement n'est plus actif. Régularisez votre situation pour rouvrir l'espace de votre établissement."}
            </p>
          </div>
        </div>
      )}

      {done && (
        <div className="callout success">
          <CheckCircle2 size={17} />
          <div>
            <strong>Demande envoyée — ticket {done}</strong>
            <p className="small">Notre équipe vérifie le règlement et active votre abonnement (30 jours, 12 mois pour l'offre Université). Vous recevrez une notification dès l'activation.</p>
          </div>
        </div>
      )}

      {hasActiveSubscription && currentSubscription && (
        <Card className="billing-active-subscription card-pad">
          <div className="billing-active-heading">
            <div className="billing-active-icon"><CheckCircle2 size={20} /></div>
            <div className="grow">
              <div className="row gap-8 wrap">
                <span className="eyebrow">{__snaT('Votre abonnement actuel')}</span>
                <Badge tone="success" dot>{__snaT('Actif')}</Badge>
              </div>
              <h2>{currentSubscription.planName}</h2>
              <p className="card-sub">
                {currentSubscription.period === 'an' ? __snaT('Offre annuelle') : __snaT('Offre mensuelle')}
                {currentSubscription.reference ? ` · ${__snaT('Référence')} ${currentSubscription.reference}` : ''}
              </p>
            </div>
          </div>

          <div className="billing-period-grid">
            <div className="billing-period-item">
              <span>{__snaT('Début de la période')}</span>
              <strong>{currentSubscription.periodStart ? formatDate(currentSubscription.periodStart) : '—'}</strong>
            </div>
            <div className="billing-period-item">
              <span>{__snaT("Date d’expiration")}</span>
              <strong>{currentSubscription.periodEnd ? formatDate(currentSubscription.periodEnd) : '—'}</strong>
            </div>
            <div className="billing-period-item">
              <span>{__snaT('Temps restant')}</span>
              <strong>{currentSubscription.daysLeft === null ? __snaT('Sans échéance') : `${currentSubscription.daysLeft} ${__snaT('jours')}`}</strong>
            </div>
          </div>

          {teamUsage && (
            <div className="billing-seat-usage">
              <div className="row gap-10 wrap">
                <strong>{__snaT("Comptes d’équipe actifs")}</strong>
                <span className="billing-seat-count">
                  {teamUsage.used} / {teamUsage.unlimited ? __snaT('Illimité') : teamUsage.limit}
                </span>
              </div>
              {!teamUsage.unlimited && (
                <div className="billing-seat-track" role="progressbar" aria-valuemin={0} aria-valuemax={100}
                  aria-valuenow={teamUsage.percent} aria-label={__snaT("Utilisation des comptes d’équipe")}>
                  <span style={{ width: `${teamUsage.percent}%` }} />
                </div>
              )}
              <p className="tiny muted">
                {teamUsage.unlimited
                  ? __snaT('Votre offre ne limite pas le nombre de comptes d’équipe.')
                  : __snaT('{value1} place(s) disponible(s).', { value1: teamUsage.remaining ?? 0 })}
              </p>
            </div>
          )}

          {!!currentSubscription.features.length && (
            <ul className="billing-active-features">
              {currentSubscription.features.map((feature) => <li key={feature}><CheckCircle2 size={14} />{feature}</li>)}
            </ul>
          )}
        </Card>
      )}

      {!hasActiveSubscription && <div className="grid grid-3">
        {isLoading && [0, 1, 2].map((key) => (
          <Card key={key} className="card-pad"><SkeletonLine width="60%" /><SkeletonLine width="40%" /></Card>
        ))}
        {(data?.plans ?? []).map((plan) => {
          const active = plan.id === planId;
          return (
            <button
              key={plan.id}
              type="button"
              className={`plan-tile${active ? ' active' : ''}`}
              onClick={() => setPlanId(plan.id)}
              aria-pressed={active}
            >
              {plan.popular && <span className="plan-flag">{<StaticText source={"Le plus choisi"} />}</span>}
              <div className="row gap-8">
                <strong className="plan-name">{plan.name}</strong>
                {plan.id === data?.tenant?.plan && <Badge tone="success">Offre actuelle</Badge>}
              </div>
              <p className="small muted" style={{ minHeight: 34 }}>{plan.tagline}</p>
              <div className="plan-amount">{priceOf(plan)}</div>
              <p className="tiny muted">
                {plan.manualOnly
                  ? 'Souscription sur demande · activation manuelle par notre équipe.'
                  : <>par {__snaT(plan.period === 'an' ? '/an' : '/mois')} · {(plan.priceFcfa ?? 0).toLocaleString('fr-FR')}{<StaticText source={" FCFA"} />}</>}
              </p>
              <ul className="plan-features">
                {plan.features.map((feature) => (
                  <li key={feature}><CheckCircle2 size={13} /> {feature}</li>
                ))}
              </ul>
              <span className={`plan-select${active ? ' active' : ''}`}>{active ? 'Offre sélectionnée' : 'Choisir cette offre'}</span>
            </button>
          );
        })}
      </div>}

      <div className={hasActiveSubscription ? 'stack gap-16' : 'grid grid-2'} style={{ alignItems: 'start' }}>
        {!hasActiveSubscription && (manualOnly ? (
          <Card className="card-pad">
            <h3 className="card-title">Offre Université — sur demande</h3>
            <p className="card-sub">Aucun montant public ni paiement en ligne. Contactez notre service pour convenir de l’offre ; notre équipe enregistrera et activera l’abonnement manuellement.</p>
            <div className="row gap-10" style={{ marginTop: 16 }}>
              {supportHref && <a className="btn btn-primary" href={supportHref}>
                {__snaT('Contacter le support')}
              </a>}
            </div>
          </Card>
        ) : (
          <Card className="card-pad">
            <h3 className="card-title">{__snaT("Moyen de paiement")}</h3>
            {!onlineSubscriptionAllowed && (
              <p className="small muted">{__snaT('Le paiement en ligne de l’abonnement n’est pas activé pour cet établissement. Déclarez votre règlement ci-dessous ou contactez la plateforme.')}</p>
            )}
          <p className="card-sub">Paiement sécurisé — aucune donnée bancaire n'est stockée.</p>
          <div className="method-grid">
            {methods.map((option) => (
              <button
                key={option.id}
                type="button"
                className={`method-card${effectiveMethod === option.id ? ' active' : ''}`}
                onClick={() => setMethod(option.id)}
              >
                <option.icon size={17} />
                <div>
                  <strong>{__snaT(option.label)}</strong>
                  <span>{__snaT(option.hint)}</span>
                </div>
              </button>
            ))}
          </div>

          {online && !optCard && (
            <div className="callout">
              <ShieldCheck size={16} />
              <div>
                <strong>Paiement sécurisé Monerails</strong>
                <p className="small">
                  Vous êtes redirigé vers la page de paiement : choisissez votre réseau
                  (MTN MoMo, Airtel Money, Orange Money, Moov, Wave…) ou réglez par carte
                  bancaire. L'abonnement s'active automatiquement dès la confirmation.
                </p>
              </div>
            </div>
          )}
          {usingOptMobile && optCard && selected && !selected.manualOnly && (
            <div className="callout">
              <Smartphone size={16} />
              <div>
                <strong>Mobile Money · OPT Gateway</strong>
                <p className="small">{__snaT('Le montant est encaissé en francs congolais ({value1}). Vous êtes redirigé vers la page de paiement sécurisée OPT Gateway, où vous choisissez Mobile Money (ou un autre moyen) ; l’abonnement s’active après confirmation.', { value1: optCard.prices[selected.id]?.CDF != null ? formatCurrency(optCard.prices[selected.id]?.CDF ?? 0, 'CDF') : '—' })}</p>
              </div>
            </div>
          )}
          {usingOptCard && optCard && selected && !selected.manualOnly && (
            <div className="callout">
              <ShieldCheck size={16} />
              <div>
                <strong>Carte bancaire · OPT Gateway</strong>
                <p className="small">Choisissez la devise de votre carte. Vous êtes redirigé vers la page de paiement sécurisée OPT Gateway ; l'abonnement s'active après confirmation du prestataire.</p>
                <div className="method-grid">
                  {optCard.currencies.map((code) => {
                    const amount = optCard.prices[selected.id]?.[code as 'USD' | 'CDF'] ?? null;
                    return (
                      <button
                        key={code}
                        type="button"
                        className={`method-card${optCurrency === code ? ' active' : ''}`}
                        onClick={() => setOptCurrency(code as 'USD' | 'CDF')}
                      >
                        <Banknote size={17} />
                        <div>
                          <strong>{code}</strong>
                          <span>{amount === null ? '—' : formatCurrency(amount, code)}</span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}
          {online && !optCard && <MonerailsCoverage schoolCountry={data?.tenant?.countryCode ?? user?.tenant?.countryCode} />}
          {effectiveMethod === 'mobile_money' && (
            <Field label="Numéro Mobile Money (facultatif)" hint="Pré-rempli sur la page de paiement OPT Gateway ; vous pourrez le corriger.">
              <Input value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="+242 06 000 00 00" />
            </Field>
          )}
          {effectiveMethod === 'virement' && (
            <div className="callout">
              <Landmark size={16} />
              <div>
                <strong>Coordonnées bancaires</strong>
                <p className="small">Banque : UBA Congo · IBAN : CG39 3000 1000 2000 3000 4000 555<br />Référence à rappeler : {data?.tenant?.name ?? 'votre établissement'}. Déclarez le virement ci-dessous : l'accès est ouvert dès réception par notre équipe.</p>
              </div>
            </div>
          )}
          {effectiveMethod === 'especes' && (
            <div className="callout">
              <Banknote size={16} />
              <div>
                <strong>Paiement au guichet</strong>
                <p className="small">Présentez la référence de votre établissement dans l'agence partenaire, puis déclarez le règlement ci-dessous ; l'accès est ouvert dès validation.</p>
              </div>
            </div>
          )}

          {error && <p className="error-text" style={{ marginTop: 10 }}>{error}</p>}

          <div className="row gap-10" style={{ marginTop: 16, alignItems: 'center' }}>
            <Button variant="primary" icon={online ? CreditCard : ShieldCheck} loading={pending} onClick={pay} disabled={!selected}>
              {usingOptCard ? `Payer en ${optCurrency} par carte` : usingOptMobile ? 'Payer par Mobile Money' : online ? `Payer ${selected ? priceOf(selected) : ''} en ligne` : 'Déclarer le paiement'}
            </Button>
            <span className="tiny muted"><LockKeyhole size={12} /> {usingOptCard || usingOptMobile ? 'OPT Gateway · paiement sécurisé' : online ? 'Monerails · 3D Secure' : 'activation par notre équipe'}</span>
          </div>
          </Card>
        ))}

        <Card className="card-pad">
          <div className="row gap-8" style={{ marginBottom: 12 }}>
            <Receipt size={17} />
            <h3 className="card-title">Mes reçus</h3>
          </div>
          {isLoading && <TableSkeleton rows={3} cols={3} />}
          {!isLoading && !(data?.invoices.length) && (
            <EmptyState
              title="Aucun paiement pour l'instant"
              description="Votre essai gratuit est en cours. Les reçus apparaîtront ici dès le premier règlement."
              icon={Receipt}
            />
          )}
          {!!data?.invoices.length && (
            <div className="stack gap-10">
              {data.invoices.map((invoice) => (
                <div key={invoice.id} className="invoice-row">
                  <div className="grow">
                    <strong>{invoice.reference}</strong>
                    <div className="tiny muted">
                      {invoice.plan} · {formatDate(invoice.createdAt)} · {METHODS.find((m) => m.id === invoice.method)?.label ?? invoice.method}
                      {invoice.periodStart ? ` · ${formatDate(invoice.periodStart)}` : ''}
                    </div>
                  </div>
                  <div className="right">
                    {invoice.amount === undefined || invoice.amount === null
                      ? <Badge tone={invoice.status === 'paye' ? 'success' : 'neutral'}>{invoice.status === 'paye' ? __snaT('Réglé') : __snaT('À vérifier')}</Badge>
                      : <strong>{formatCurrency(invoice.amount, invoice.currency)}</strong>}
                    <div className="tiny muted">
                      {invoice.periodEnd ? `jusqu'au ${formatDate(invoice.periodEnd)}` : ''}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>

      <Card className="card-pad">
        <div className="row gap-12 wrap">
          <Sparkles size={17} />
          <div className="grow">
            <strong>{hasActiveSubscription ? __snaT('Une question sur votre abonnement ?') : __snaT("Besoin d'une facture ou d'un devis ?")}</strong>
            <p className="small muted">
              {supportHref && <a href={supportHref}>{__snaT('Contacter le support')}</a>}
              {supportContact.hours ? ` · ${supportContact.hours}` : ''}
              {data?.tenant ? ` ${__snaT('Devise de facturation : {value1}.', { value1: data.tenant.currency })}` : ''}
              {data?.tenant ? ` ${__snaT('Utilisateurs inclus : {value1}.', { value1: formatNumber(data.tenant.seats ?? 0) })}` : ''}
            </p>
          </div>
          <Badge tone="neutral"><AlertTriangle size={12} /> Aucun engagement caché</Badge>
        </div>
      </Card>
    </div>
  );
}

export default Billing;
