import { useLanguage as useLanguageForStaticUI, translate as translateStaticUI } from '../../lib/language';
import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Banknote, CheckCircle2, Clock3, Mail, RefreshCw, Save, Search, ShieldCheck, Smartphone, UsersRound,
} from 'lucide-react';
import { ApiError, get, post, put } from '../../lib/api';
import { Badge, Button, Card, EmptyState, Field, Input, Select, SectionHead, StatCard, TableSkeleton } from '../../components/ui';
import { ConfirmDialog, Modal } from '../../components/overlays';
import { useToast } from '../../components/toast';
import { formatDateTime } from '../../lib/format';
import { StaticText } from '../../components/static-text';

type PayrollEmployee = {
  employeeKey: string; userId: string | null; teacherId: string | null; name: string; role: string;
  accountRole: string; employeeNumber: string | null; baseAmountMinor: number; currency: string;
  mobileMoneyOperator: string | null; mobileMoneyConfigured: boolean; mobileMoneyPhoneHint: string | null;
  bankName: string | null; bankConfigured: boolean; bankAccountHint: string | null;
};
type PayrollTeam = {
  employees: PayrollEmployee[]; currency: string; decimals: number;
  operators: { code: string; label: string; payoutBps: number; source: string }[];
  wallet: { availableMinor: number; providerFundsAvailableMinor: number; currency: string; unreconciledMinor: number };
  monerailsConfigured: boolean;
};
type PayrollItem = {
  id: string; employeeKey: string; userId: string | null; teacherId: string | null; name: string;
  role: string; employeeNumber: string | null; amountMinor: number; currency: string;
  fundingSource: 'wallet' | 'external'; method: 'mobile_money' | 'bank' | 'cash';
  destinationHint: string | null; operator: string | null; bankName: string | null;
  status: string; withdrawalId: string | null; transferReference: string | null;
  note: string | null; paidAt: string | null;
};
type PayrollRun = {
  id: string; period: string; fundingSource: 'wallet' | 'external'; status: string;
  currency: string; totalMinor: number; createdAt: string; updatedAt: string;
  authorizedAt: string | null; items: PayrollItem[];
};
type PayrollRunSummary = {
  id: string; period: string; fundingSource: 'wallet' | 'external'; status: string;
  currency: string; totalMinor: number; createdAt: string; itemCount: number;
  paidCount: number; failedCount: number;
};
type PayrollReadiness = {
  ready: boolean; issues: string[]; totalMinor: number; expectedPayoutFeesMinor: number;
  wallet: { principalAvailableMinor: number; providerFundsAvailableMinor: number; currency: string } | null;
};
type PayrollChallenge = { emailCodeRequired: boolean; ticket?: string; emailHint?: string; emailProvider?: string | null };
type ActiveChallenge = { emailCodeRequired: boolean; ticket: string | null; emailHint?: string; emailProvider?: string | null };
type ProcessResult = {
  run: PayrollRun; item: PayrollItem | null; remainingAuthorized: number; pendingCount: number;
};
type Selection = { selected: boolean; amount: string; method: 'mobile_money' | 'bank' | 'cash' };
type ProfileForm = {
  baseAmount: string; mobileMoneyOperator: string; mobileMoneyPhone: string; clearMobileMoney: boolean;
  bankName: string; bankAccount: string; clearBankAccount: boolean;
};

const RUN_STATUS: Record<string, { label: string; tone: 'success' | 'warning' | 'danger' | 'neutral' }> = {
  draft: { label: 'Brouillon à vérifier', tone: 'neutral' },
  authorized: { label: 'Confirmé', tone: 'warning' },
  processing: { label: 'Paiements en cours', tone: 'warning' },
  partial: { label: 'Partiel / à contrôler', tone: 'warning' },
  paid: { label: 'Payé', tone: 'success' },
  cancelled: { label: 'Annulé', tone: 'neutral' },
};
const ITEM_STATUS: Record<string, { label: string; tone: 'success' | 'warning' | 'danger' | 'neutral' }> = {
  draft: { label: 'À vérifier', tone: 'neutral' },
  authorized: { label: 'Autorisé', tone: 'warning' },
  processing: { label: 'En attente Monerails', tone: 'warning' },
  manual_pending: { label: 'À payer hors plateforme', tone: 'warning' },
  paid: { label: 'Payé', tone: 'success' },
  failed: { label: 'Échec — à contrôler', tone: 'danger' },
  cancelled: { label: 'Annulé', tone: 'neutral' },
};

function money(minor: number, currency: string, decimals: number) {
  const amount = (Number(minor) || 0) / (10 ** decimals);
  return `${new Intl.NumberFormat('fr-FR', {
    minimumFractionDigits: decimals, maximumFractionDigits: decimals,
  }).format(amount)} ${currency}`;
}

function amountInput(minor: number, decimals: number) {
  return decimals ? (minor / (10 ** decimals)).toFixed(decimals) : String(minor || '');
}

function amountMinor(value: string, decimals: number): number | null {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const factor = 10 ** decimals;
  const minor = Math.round(amount * factor);
  return Number.isSafeInteger(minor) && minor > 0 && Math.abs(amount * factor - minor) < 0.000001
    ? minor : null;
}

function payoutMethodLabel(method: PayrollItem['method']) {
  if (method === 'mobile_money') return 'Mobile Money';
  if (method === 'bank') return 'Virement bancaire';
  return 'Espèces';
}

function defaultSelection(employee: PayrollEmployee, source: 'wallet' | 'external', decimals: number): Selection {
  return {
    selected: false,
    amount: employee.baseAmountMinor ? amountInput(employee.baseAmountMinor, decimals) : '',
    method: source === 'wallet' ? 'mobile_money' : employee.bankConfigured && employee.bankName ? 'bank' : 'cash',
  };
}

export function PayrollTab() {
  const language = useLanguageForStaticUI();
  const t = (text: string, values?: Readonly<Record<string, string | number>>) => translateStaticUI(language, text, values);
  const queryClient = useQueryClient();
  const toast = useToast();
  const [period, setPeriod] = useState('');
  const [fundingSource, setFundingSource] = useState<'wallet' | 'external'>('wallet');
  const [selection, setSelection] = useState<Record<string, Selection>>({});
  const [employeeQuery, setEmployeeQuery] = useState('');
  const [editEmployee, setEditEmployee] = useState<PayrollEmployee | null>(null);
  const [profileForm, setProfileForm] = useState<ProfileForm>({
    baseAmount: '', mobileMoneyOperator: '', mobileMoneyPhone: '', clearMobileMoney: false,
    bankName: '', bankAccount: '', clearBankAccount: false,
  });
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [challenge, setChallenge] = useState<ActiveChallenge | null>(null);
  const [emailCode, setEmailCode] = useState('');
  const [confirmRun, setConfirmRun] = useState(false);
  const [cancelRun, setCancelRun] = useState(false);
  const [manualTarget, setManualTarget] = useState<PayrollItem | null>(null);
  const [manualReferences, setManualReferences] = useState<Record<string, string>>({});
  const [processingRun, setProcessingRun] = useState(false);
  const [processingMessage, setProcessingMessage] = useState('');
  const [refreshErrors, setRefreshErrors] = useState<string[]>([]);

  const team = useQuery({
    queryKey: ['finance', 'payroll', 'team'],
    queryFn: () => get<PayrollTeam>('/finance/payroll/team'),
  });
  const runs = useQuery({
    queryKey: ['finance', 'payroll', 'runs'],
    queryFn: () => get<{ items: PayrollRunSummary[] }>('/finance/payroll/runs'),
  });
  const detail = useQuery({
    queryKey: ['finance', 'payroll', 'run', selectedRunId],
    queryFn: () => get<{ run: PayrollRun; readiness: PayrollReadiness | null }>(`/finance/payroll/runs/${selectedRunId}`),
    enabled: Boolean(selectedRunId),
  });
  const employees = team.data?.employees ?? [];
  const currentRun = detail.data?.run ?? null;
  const readiness = detail.data?.readiness ?? null;
  const decimals = team.data?.decimals ?? 0;
  const currency = team.data?.currency ?? 'XAF';
  const factor = 10 ** decimals;

  useEffect(() => {
    if (!team.data) return;
    setSelection((current) => {
      const next = { ...current };
      for (const employee of team.data.employees) {
        if (!next[employee.employeeKey]) next[employee.employeeKey] = defaultSelection(employee, fundingSource, team.data.decimals);
      }
      return next;
    });
  }, [team.data, fundingSource]);

  useEffect(() => {
    if (!selectedRunId && runs.data?.items.length) setSelectedRunId(runs.data.items[0].id);
  }, [selectedRunId, runs.data]);

  const visibleEmployees = useMemo(() => {
    const search = employeeQuery.trim().toLocaleLowerCase('fr');
    if (!search) return employees;
    return employees.filter((employee) => `${employee.name} ${employee.role} ${employee.employeeNumber ?? ''}`
      .toLocaleLowerCase('fr').includes(search));
  }, [employees, employeeQuery]);

  function updateSelection(employee: PayrollEmployee, patch: Partial<Selection>) {
    setSelection((current) => ({
      ...current,
      [employee.employeeKey]: {
        ...(current[employee.employeeKey] ?? defaultSelection(employee, fundingSource, decimals)),
        ...patch,
      },
    }));
  }

  function invalidatePayroll() {
    queryClient.invalidateQueries({ queryKey: ['finance', 'payroll'] });
    queryClient.invalidateQueries({ queryKey: ['finance', 'wallet'] });
  }

  function openProfile(employee: PayrollEmployee) {
    setEditEmployee(employee);
    setProfileForm({
      baseAmount: amountInput(employee.baseAmountMinor, decimals),
      mobileMoneyOperator: employee.mobileMoneyOperator ?? team.data?.operators[0]?.code ?? '',
      mobileMoneyPhone: '', clearMobileMoney: false,
      bankName: employee.bankName ?? '', bankAccount: '', clearBankAccount: false,
    });
  }

  const saveProfile = useMutation({
    mutationFn: () => {
      if (!editEmployee) throw new Error('Choisissez un membre du personnel.');
      const baseAmount = Number(profileForm.baseAmount || 0);
      const amount = Number.isFinite(baseAmount) && baseAmount >= 0
        ? Math.round(baseAmount * factor) : -1;
      return put<{ employee: PayrollEmployee }>(`/finance/payroll/team/${encodeURIComponent(editEmployee.employeeKey)}`, {
        baseAmountMinor: amount,
        mobileMoneyOperator: profileForm.mobileMoneyOperator || null,
        mobileMoneyPhone: profileForm.clearMobileMoney ? null : profileForm.mobileMoneyPhone.trim() || undefined,
        bankName: profileForm.bankName.trim() || null,
        bankAccount: profileForm.clearBankAccount ? null : profileForm.bankAccount.trim() || undefined,
      });
    },
    onSuccess: ({ employee }) => {
      toast.success(t('Coordonnées de paie enregistrées'), `${employee.name} · ${employee.role}`);
      setEditEmployee(null);
      invalidatePayroll();
    },
    onError: (error) => toast.error(t('Enregistrement impossible'), error instanceof ApiError ? error.message : t('Vérifiez les champs saisis.')),
  });

  const createRun = useMutation({
    mutationFn: () => {
      const selected = employees.flatMap((employee) => {
        const value = selection[employee.employeeKey];
        if (!value?.selected) return [];
        const amount = amountMinor(value.amount, decimals);
        return amount ? [{ employeeKey: employee.employeeKey, amountMinor: amount, method: value.method }] : [];
      });
      return post<{ run: PayrollRun; readiness: PayrollReadiness }>('/finance/payroll/runs', {
        period: period.trim(), fundingSource, employees: selected,
      });
    },
    onSuccess: ({ run }) => {
      setSelectedRunId(run.id);
      setChallenge(null);
      setEmailCode('');
      toast.success(t('Brouillon de paie préparé'), t('Vérifiez les montants et les bénéficiaires avant de confirmer le lot.'));
      invalidatePayroll();
    },
    onError: (error) => toast.error(t('Création du lot impossible'), error instanceof ApiError ? error.message : t('Vérifiez la période, les montants et les coordonnées.')),
  });

  const sendChallenge = useMutation({
    mutationFn: () => {
      if (!currentRun) throw new Error('Aucun lot sélectionné.');
      return post<PayrollChallenge>(`/finance/payroll/runs/${currentRun.id}/challenge`, {});
    },
    onSuccess: (result) => {
      setChallenge({ ...result, ticket: result.ticket ?? null });
      setEmailCode('');
      toast.success(
        result.emailCodeRequired ? t('Envoi du code accepté') : t('Lot prêt à confirmer'),
        result.emailCodeRequired
          ? t('Le fournisseur {provider} a accepté l’envoi à {email}, sans confirmer sa réception. Vérifiez la boîte de réception, les indésirables et l’adresse liée à votre compte.', {
            provider: result.emailProvider ?? '—', email: result.emailHint ?? '',
          })
          : t('Le contrôle e-mail est désactivé uniquement dans cet environnement de test.'),
      );
    },
    onError: (error) => toast.error(t('Vérification impossible'), error instanceof ApiError ? error.message : t('Impossible de préparer la confirmation.')),
  });

  async function continueWalletRun(initial: ProcessResult) {
    let result = initial;
    setProcessingRun(true);
    setProcessingMessage(t('Envoi des paiements autorisés…'));
    try {
      while (result.remainingAuthorized > 0) {
        const next = await post<ProcessResult>(`/finance/payroll/runs/${result.run.id}/process-next`, { confirmed: true });
        result = next;
        queryClient.setQueryData(['finance', 'payroll', 'run', result.run.id], {
          run: result.run, readiness: null,
        });
        if (!result.item) break;
      }
      if (result.pendingCount > 0) {
        toast.success(t('Lot envoyé à Monerails'), t('Les paiements en attente seront rapprochés par webhook ou lors de l’actualisation.'));
      } else if (result.run.status === 'paid') {
        toast.success(t('Paie terminée'), `${result.run.items.length} ${t('paiement(s) confirmé(s).')}`);
      } else if (result.run.status === 'partial') {
        toast.error(t('Lot partiel'), t('Consultez les lignes en échec avant de préparer un autre lot.'));
      }
      setProcessingMessage('');
      invalidatePayroll();
    } catch (error) {
      toast.error(t('Traitement interrompu'), error instanceof ApiError ? error.message : t('Actualisez le lot avant toute nouvelle action.'));
      queryClient.invalidateQueries({ queryKey: ['finance', 'payroll', 'run', result.run.id] });
      invalidatePayroll();
    } finally {
      setProcessingRun(false);
    }
  }

  const confirm = useMutation({
    mutationFn: () => {
      if (!currentRun || !challenge) throw new Error('Demandez d’abord la confirmation du lot.');
      return post<ProcessResult>(`/finance/payroll/runs/${currentRun.id}/confirm`, {
        confirmed: true,
        ...(challenge.ticket ? { ticket: challenge.ticket, code: emailCode.trim() } : {}),
      });
    },
    onSuccess: async (result) => {
      setConfirmRun(false);
      setChallenge(null);
      setEmailCode('');
      queryClient.setQueryData(['finance', 'payroll', 'run', result.run.id], {
        run: result.run, readiness: null,
      });
      invalidatePayroll();
      if (result.run.fundingSource === 'wallet') {
        if (result.remainingAuthorized > 0) await continueWalletRun(result);
        else if (result.pendingCount > 0) toast.success(t('Payout transmis'), t('Le statut final sera confirmé par Monerails.'));
        else if (result.run.status === 'paid') toast.success(t('Paie terminée'), t('Le payout Monerails a été confirmé.'));
        else toast.error(t('Lot à contrôler'), t('Aucun nouveau payout n’a été envoyé. Vérifiez les statuts du lot.'));
      } else {
        toast.success(t('Lot externe confirmé'), t('Aucun transfert n’a été exécuté par la plateforme. Enregistrez chaque paiement après confirmation hors plateforme.'));
      }
    },
    onError: (error) => toast.error(t('Confirmation refusée'), error instanceof ApiError ? error.message : t('Le code ou la préparation du lot n’est plus valide.')),
  });

  const manualPaid = useMutation({
    mutationFn: () => {
      if (!manualTarget) throw new Error('Aucune ligne sélectionnée.');
      return post<{ run: PayrollRun }>(`/finance/payroll/items/${manualTarget.id}/paid`, {
        confirmed: true,
        transferReference: manualReferences[manualTarget.id]?.trim() || null,
      });
    },
    onSuccess: ({ run }) => {
      setManualTarget(null);
      toast.success(t('Paiement externe enregistré'), t('La ligne a été marquée payée et journalisée.'));
      queryClient.setQueryData(['finance', 'payroll', 'run', run.id], { run, readiness: null });
      invalidatePayroll();
    },
    onError: (error) => toast.error(t('Paiement non enregistré'), error instanceof ApiError ? error.message : t('Vérifiez la référence et réessayez.')),
  });

  const cancel = useMutation({
    mutationFn: () => currentRun
      ? post<{ run: PayrollRun }>(`/finance/payroll/runs/${currentRun.id}/cancel`, { confirmed: true })
      : Promise.reject(new Error('Aucun lot sélectionné.')),
    onSuccess: ({ run }) => {
      setCancelRun(false);
      setChallenge(null);
      queryClient.setQueryData(['finance', 'payroll', 'run', run.id], { run, readiness: null });
      toast.success(t('Lot annulé'), t('Aucun nouveau transfert ne sera envoyé pour ce lot.'));
      invalidatePayroll();
    },
    onError: (error) => toast.error(t('Annulation impossible'), error instanceof ApiError ? error.message : t('Actualisez le lot et vérifiez son état.')),
  });

  const refresh = useMutation({
    mutationFn: () => currentRun
      ? post<{ run: PayrollRun; errors: string[] }>(`/finance/payroll/runs/${currentRun.id}/refresh`, {})
      : Promise.reject(new Error('Aucun lot sélectionné.')),
    onSuccess: ({ run, errors }) => {
      setRefreshErrors(errors);
      queryClient.setQueryData(['finance', 'payroll', 'run', run.id], { run, readiness: null });
      invalidatePayroll();
      if (errors.length) toast.error(t('Rapprochement incomplet'), errors[0]);
    },
    onError: (error) => toast.error(t('Actualisation impossible'), error instanceof ApiError ? error.message : t('Vérification Monerails impossible.')),
  });

  const selectedCount = employees.filter((employee) => selection[employee.employeeKey]?.selected).length;
  const selectedTotal = employees.reduce((sum, employee) => {
    const value = selection[employee.employeeKey];
    if (!value?.selected) return sum;
    return sum + (amountMinor(value.amount, decimals) ?? 0);
  }, 0);
  const canCreate = Boolean(period.trim().length >= 2 && selectedCount > 0
    && employees.filter((employee) => selection[employee.employeeKey]?.selected)
      .every((employee) => {
        const row = selection[employee.employeeKey];
        const amountValid = amountMinor(row?.amount ?? '', decimals) !== null;
        const destinationReady = fundingSource === 'wallet'
          ? employee.mobileMoneyConfigured
          : row?.method === 'cash' || (employee.bankConfigured && Boolean(employee.bankName?.trim()));
        return amountValid && destinationReady;
      }));
  const status = currentRun ? RUN_STATUS[currentRun.status] ?? RUN_STATUS.draft : RUN_STATUS.draft;
  const canCancel = Boolean(currentRun && (currentRun.status === 'draft'
    || (currentRun.fundingSource === 'external' && ['authorized', 'partial'].includes(currentRun.status)
      && !currentRun.items.some((item) => item.status === 'paid'))));
  const remainingAuthorized = currentRun?.items.filter((item) => item.status === 'authorized').length ?? 0;
  const pendingPayouts = currentRun?.items.filter((item) => item.status === 'processing').length ?? 0;

  function chooseSource(value: 'wallet' | 'external') {
    setFundingSource(value);
    setSelection((current) => {
      const next = { ...current };
      for (const employee of employees) {
        const existing = next[employee.employeeKey] ?? defaultSelection(employee, value, decimals);
        next[employee.employeeKey] = {
          ...existing,
          method: value === 'wallet' ? 'mobile_money' : existing.method === 'cash' || existing.method === 'bank'
            ? existing.method : employee.bankConfigured && employee.bankName ? 'bank' : 'cash',
        };
      }
      return next;
    });
  }

  return (
    <div className="stack-16 payroll-workspace">
      <header className="payroll-hero">
        <div className="payroll-hero-main">
          <span className="payroll-hero-icon"><UsersRound size={23} /></span>
          <div className="payroll-hero-copy">
            <h2><StaticText source="Paie du personnel" /></h2>
            <p><StaticText source="Préparez et suivez les paiements de votre équipe." /></p>
          </div>
        </div>
        <div className="payroll-hero-confirm"><ShieldCheck size={17} /><span><StaticText source="Confirmation explicite requise" /></span></div>
      </header>
      <div className="m-card-note payroll-policy-note">
        <ShieldCheck size={17} />
        <span><StaticText source="Aucune paie automatique ni périodicité n’est activée. Chaque lot reste un brouillon jusqu’à votre confirmation explicite. Les coordonnées de versement sont chiffrées au repos." /></span>
      </div>

      {team.isLoading ? <TableSkeleton rows={5} /> : team.isError ? (
        <Card><EmptyState icon={RefreshCw} title={<StaticText source="Équipe de paie indisponible" />} description={team.error instanceof ApiError ? team.error.message : t('Impossible de charger les membres du personnel.')} action={<Button icon={RefreshCw} onClick={() => team.refetch()}><StaticText source="Réessayer" /></Button>} /></Card>
      ) : (
        <div className="grid payroll-columns">
          <div className="stack-16">
            <Card className="payroll-panel payroll-preparation">
              <SectionHead title={<StaticText source="Préparer un lot" />} action={<UsersRound size={16} />} />
              <div className="form-grid payroll-form-grid">
                <Field label={<StaticText source="Période ou libellé de paie" />} className="span-2" hint={<StaticText source="Saisissez librement la période. Aucun calendrier mensuel n’est imposé." />}>
                  <Input value={period} onChange={(event) => setPeriod(event.target.value)} maxLength={40} placeholder={t('Saisir un libellé libre')} />
                </Field>
                <Field label={<StaticText source="Source de financement" />} className="span-2">
                  <Select value={fundingSource} onChange={(event) => chooseSource(event.target.value as 'wallet' | 'external')}>
                    <option value="wallet">{t('Solde retirable de l’établissement — Mobile Money')}</option>
                    <option value="external">{t('Fonds externes — paiement suivi manuellement')}</option>
                  </Select>
                </Field>
                <div className="payroll-kpis span-2">
                  <StatCard label={<StaticText source="Sélectionnés" />} value={String(selectedCount)} icon={UsersRound} />
                  <StatCard label={<StaticText source="Total du brouillon" />} value={money(selectedTotal, currency, decimals)} icon={Banknote} />
                  {fundingSource === 'wallet'
                    ? <StatCard label={<StaticText source="Solde retirable estimé" />} value={money(team.data?.wallet.availableMinor ?? 0, currency, decimals)} icon={Smartphone} tone="info" />
                    : <StatCard label={<StaticText source="Source de financement" />} value={t('Fonds externes')} icon={Banknote} tone="amber" />}
                </div>
                {fundingSource === 'wallet' && !team.data?.monerailsConfigured && (
                  <div className="form-alert span-2"><StaticText source="Monerails n’est pas configuré (clé API et secret webhook requis). Le brouillon peut être préparé, mais aucun payout ne pourra être confirmé." /></div>
                )}
                {fundingSource === 'wallet' && (team.data?.wallet.unreconciledMinor ?? 0) > 0 && (
                  <div className="m-card-note span-2"><StaticText source="Une partie des encaissements n’est pas encore rapprochée avec le solde prestataire; le contrôle du lot utilisera uniquement les fonds confirmés." /></div>
                )}
              </div>

              <div className="payroll-beneficiary-toolbar">
                <div className="payroll-beneficiary-title">
                  <strong><StaticText source="Bénéficiaires" /></strong>
                  <Badge tone="neutral">{selectedCount}</Badge>
                </div>
                <div className="search payroll-search">
                  <Search size={15} aria-hidden="true" />
                  <Input value={employeeQuery} onChange={(event) => setEmployeeQuery(event.target.value)} placeholder={t('Rechercher dans l’équipe…')} aria-label={t('Rechercher dans l’équipe…')} />
                </div>
              </div>
              {employees.length === 0 ? <EmptyState icon={UsersRound} title={<StaticText source="Aucun membre actif" />} description={<StaticText source="Ajoutez ou réactivez un enseignant, un membre du personnel ou un responsable dans l’équipe de l’établissement." />} /> : (
                <div className="table-wrap payroll-table-wrap">
                  <table className="table payroll-table">
                    <thead><tr>
                      <th aria-label={t('Sélection')} />
                      <th><StaticText source="Membre" /></th>
                      <th className="num"><StaticText source="Montant" /></th>
                      <th><StaticText source="Mode" /></th>
                      <th><StaticText source="Coordonnées" /></th>
                    </tr></thead>
                    <tbody>
                      {visibleEmployees.map((employee) => {
                        const row = selection[employee.employeeKey] ?? defaultSelection(employee, fundingSource, decimals);
                        const missingDetails = fundingSource === 'wallet'
                          ? !employee.mobileMoneyConfigured
                          : row.method === 'bank' && (!employee.bankConfigured || !employee.bankName);
                        const majorInput = row.amount;
                        return (
                          <tr key={employee.employeeKey}>
                            <td>
                              <input aria-label={`${t('Inclure')} ${employee.name}`} type="checkbox" checked={row.selected}
                                onChange={(event) => updateSelection(employee, { selected: event.target.checked })} />
                            </td>
                            <td>
                              <strong>{employee.name}</strong>
                              <div className="muted-xs">{employee.role}{employee.employeeNumber ? ` · ${employee.employeeNumber}` : ''}</div>
                            </td>
                            <td className="num" style={{ minWidth: 130 }}>
                              <Input aria-label={`${t('Montant de paie')} ${employee.name}`} type="number" min="0" step={decimals ? `0.${'0'.repeat(Math.max(0, decimals - 1))}1` : '1'}
                                value={majorInput} onChange={(event) => updateSelection(employee, { amount: event.target.value })} />
                            </td>
                            <td style={{ minWidth: 150 }}>
                              {fundingSource === 'wallet' ? <Badge tone="info">Mobile Money</Badge> : (
                                <Select value={row.method === 'mobile_money' ? 'cash' : row.method}
                                  onChange={(event) => updateSelection(employee, { method: event.target.value as 'bank' | 'cash' })}>
                                  <option value="bank" disabled={!employee.bankConfigured || !employee.bankName}>{t('Virement bancaire')}</option>
                                  <option value="cash">{t('Espèces')}</option>
                                </Select>
                              )}
                            </td>
                            <td>
                              <div className="muted-xs">{fundingSource === 'wallet'
                                ? employee.mobileMoneyPhoneHint ? `${employee.mobileMoneyOperator ?? ''} ${employee.mobileMoneyPhoneHint}` : t('Mobile Money non configuré')
                                : row.method === 'bank' ? `${employee.bankName ?? ''} ${employee.bankAccountHint ?? ''}` : t('À confirmer hors plateforme')}
                              </div>
                              {missingDetails && <div className="error-text"><StaticText source="Coordonnées requises" /></div>}
                              <Button size="sm" variant="ghost" icon={Save} onClick={() => openProfile(employee)}><StaticText source="Configurer" /></Button>
                            </td>
                          </tr>
                        );
                      })}
                      {visibleEmployees.length === 0 && <tr><td colSpan={5}><EmptyState icon={UsersRound} title={<StaticText source="Aucun résultat" />} /></td></tr>}
                    </tbody>
                  </table>
                </div>
              )}
              <div className="payroll-create-footer">
                <span className="muted-xs">{selectedCount} <StaticText source="bénéficiaire(s)" /></span>
                <Button variant="primary" icon={UsersRound} loading={createRun.isPending} disabled={!canCreate}
                  onClick={() => createRun.mutate()}><StaticText source="Préparer le brouillon" /></Button>
              </div>
            </Card>

            <Card className="payroll-panel payroll-history">
              <SectionHead title={<StaticText source="Historique des lots" />} action={<Button size="sm" icon={RefreshCw} onClick={() => runs.refetch()} disabled={runs.isFetching}><StaticText source="Actualiser" /></Button>} />
              {runs.isLoading ? <TableSkeleton rows={3} /> : (runs.data?.items.length ?? 0) === 0 ? (
                <EmptyState icon={Banknote} title={<StaticText source="Aucun lot de paie" />} description={<StaticText source="Les brouillons et paiements confirmés apparaîtront ici." />} />
              ) : (
                <div className="payroll-run-list">
                  {runs.data?.items.map((run) => {
                    const runStatus = RUN_STATUS[run.status] ?? RUN_STATUS.draft;
                    const selectedRun = selectedRunId === run.id;
                    return (
                      <button key={run.id} type="button" className={`payroll-run-card ${selectedRun ? 'is-selected' : ''}`}
                        aria-pressed={selectedRun}
                        onClick={() => { setSelectedRunId(run.id); setChallenge(null); setRefreshErrors([]); }}>
                        <span className="payroll-run-card-top">
                          <span className="payroll-run-card-title">
                            <span className="payroll-run-mark"><Banknote size={15} /></span>
                            <span className="payroll-run-copy">
                              <strong>{run.period}</strong>
                              <small>{run.fundingSource === 'wallet' ? t('Solde école') : t('Fonds externes')}</small>
                            </span>
                          </span>
                          <Badge tone={runStatus.tone}>{t(runStatus.label)}</Badge>
                        </span>
                        <span className="payroll-run-card-bottom">
                          <span>{run.itemCount} {t('bénéficiaire(s)')} · {formatDateTime(run.createdAt)}</span>
                          <strong>{money(run.totalMinor, run.currency, decimals)}</strong>
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </Card>
          </div>

          <Card className="payroll-panel payroll-review">
            <SectionHead title={<StaticText source="Vérification et suivi" />} action={<ShieldCheck size={16} />} />
            {detail.isLoading ? <TableSkeleton rows={5} /> : !selectedRunId || !currentRun ? (
              <EmptyState icon={ShieldCheck} title={<StaticText source="Sélectionnez un lot" />} description={<StaticText source="Préparez un brouillon ou ouvrez un lot de l’historique pour vérifier ses lignes." />} />
            ) : (
              <div className="stack-16">
                <div className="row payroll-detail-head">
                  <div>
                    <h3>{currentRun.period}</h3>
                    <div className="muted-xs" style={{ marginTop: 4 }}>{currentRun.fundingSource === 'wallet' ? t('Solde retirable de l’établissement') : t('Fonds externes')} · {formatDateTime(currentRun.createdAt)}</div>
                  </div>
                  <Badge tone={status.tone}>{t(status.label)}</Badge>
                </div>
                <div className="payroll-detail-total">
                  <StatCard label={<StaticText source="Total du lot" />} value={money(currentRun.totalMinor, currentRun.currency, decimals)} icon={Banknote} />
                </div>

                {currentRun.status === 'draft' && readiness && (
                  <div className={readiness.ready ? 'm-card-note' : 'form-alert'}>
                    {readiness.ready
                      ? <><CheckCircle2 size={15} /> <StaticText source="Le lot est prêt à être confirmé." />{currentRun.fundingSource === 'wallet' && <span> {t('Frais réseau estimés')}: {money(readiness.expectedPayoutFeesMinor, currentRun.currency, decimals)}.</span>}</>
                      : <><strong><StaticText source="À corriger avant confirmation :" /></strong><ul style={{ margin: '6px 0 0', paddingInlineStart: 20 }}>{readiness.issues.map((issue) => <li key={issue}>{issue}</li>)}</ul></>}
                  </div>
                )}

                {currentRun.status === 'draft' && (
                  <div className="stack-8">
                    {!challenge ? (
                      <Button variant="primary" icon={Mail} loading={sendChallenge.isPending} disabled={!readiness?.ready}
                        onClick={() => sendChallenge.mutate()}><StaticText source="Demander la confirmation e-mail" /></Button>
                    ) : (
                      <div className="stack-8">
                        {challenge.emailCodeRequired && <Field label={<StaticText source="Code reçu par e-mail" />} hint={`${t('Envoyé à')} ${challenge.emailHint ?? ''}`}>
                          <Input inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={emailCode}
                            onChange={(event) => setEmailCode(event.target.value.replace(/\D/g, '').slice(0, 6))} placeholder="000000" />
                        </Field>}
                        <div className="m-card-note"><ShieldCheck size={15} /><span>
                          <StaticText source="Le code est lié à ce lot. Toute modification invalide la confirmation." />
                          {challenge.emailCodeRequired && <><br /><StaticText
                            source="Le fournisseur {provider} a accepté l’envoi à {email}, sans confirmer sa réception. Vérifiez la boîte de réception, les indésirables et l’adresse liée à votre compte."
                            values={{ provider: challenge.emailProvider ?? '—', email: challenge.emailHint ?? '' }}
                          /></>}
                        </span></div>
                        <Button variant="primary" icon={CheckCircle2} disabled={challenge.emailCodeRequired && emailCode.length !== 6}
                          onClick={() => setConfirmRun(true)}>
                          {currentRun.fundingSource === 'wallet' ? <StaticText source="Confirmer et envoyer les payouts" /> : <StaticText source="Confirmer le lot externe" />}
                        </Button>
                        {challenge.emailCodeRequired && <Button size="sm" variant="ghost" icon={Mail}
                          loading={sendChallenge.isPending} onClick={() => { setChallenge(null); setEmailCode(''); sendChallenge.mutate(); }}>
                          <StaticText source="Renvoyer le code" />
                        </Button>}
                      </div>
                    )}
                    {canCancel && <Button variant="ghost" onClick={() => setCancelRun(true)}><StaticText source="Annuler ce brouillon" /></Button>}
                  </div>
                )}

                {currentRun.fundingSource === 'wallet' && currentRun.status !== 'draft' && remainingAuthorized > 0 && (
                  <div className="stack-8">
                    <div className="m-card-note"><Clock3 size={15} /><span><StaticText source="Le lot a déjà été confirmé. Les lignes restantes peuvent être envoyées sans réutiliser le code; aucun payout déjà réservé ne sera renvoyé." /></span></div>
                    <Button variant="primary" icon={Smartphone} loading={processingRun} onClick={() => continueWalletRun({
                      run: currentRun, item: null, remainingAuthorized, pendingCount: pendingPayouts,
                    })}><StaticText source="Continuer les paiements autorisés" /></Button>
                  </div>
                )}
                {currentRun.fundingSource === 'wallet' && pendingPayouts > 0 && (
                  <Button variant="secondary" icon={RefreshCw} loading={refresh.isPending} onClick={() => { setRefreshErrors([]); refresh.mutate(); }}>
                    <StaticText source="Vérifier auprès de Monerails" />
                  </Button>
                )}
                {currentRun.status === 'authorized' && currentRun.fundingSource === 'external' && (
                  <div className="m-card-note"><Banknote size={15} /><span><StaticText source="Lot validé. Le transfert n’a pas été exécuté par la plateforme. Confirmez chaque ligne comme payée après le virement ou le paiement en espèces hors plateforme." /></span></div>
                )}
                {processingMessage && <div className="m-card-note">{processingMessage}</div>}
                {refreshErrors.map((error) => <div className="form-alert" key={error}>{error}</div>)}

                <div className="table-wrap">
                  <table className="table">
                    <thead><tr>
                      <th><StaticText source="Bénéficiaire" /></th>
                      <th className="num"><StaticText source="Montant" /></th>
                      <th><StaticText source="Mode / destination" /></th>
                      <th><StaticText source="État" /></th>
                    </tr></thead>
                    <tbody>
                      {currentRun.items.map((item) => {
                        const itemStatus = ITEM_STATUS[item.status] ?? ITEM_STATUS.draft;
                        const reference = manualReferences[item.id] ?? '';
                        return (
                          <tr key={item.id}>
                            <td><strong>{item.name}</strong><div className="muted-xs">{item.role}{item.employeeNumber ? ` · ${item.employeeNumber}` : ''}</div></td>
                            <td className="num">{money(item.amountMinor, item.currency, decimals)}</td>
                            <td>
                              <div>{t(payoutMethodLabel(item.method))}</div>
                              <div className="muted-xs">{item.method === 'mobile_money'
                                ? `${item.operator ?? ''} ${item.destinationHint ?? ''}`
                                : item.method === 'bank' ? `${item.bankName ?? ''} ${item.destinationHint ?? ''}` : t('Espèces — confirmation externe')}
                              </div>
                              {item.transferReference && <div className="muted-xs">{t('Référence')}: {item.transferReference}</div>}
                              {item.note && item.status !== 'paid' && <div className="error-text">{item.note}</div>}
                              {currentRun.fundingSource === 'external' && item.status === 'manual_pending' && (
                                <div className="stack-8" style={{ marginTop: 8 }}>
                                  {item.method === 'bank' && <Input aria-label={`${t('Référence du virement')} ${item.name}`} value={reference}
                                    onChange={(event) => setManualReferences((current) => ({ ...current, [item.id]: event.target.value }))}
                                    placeholder={t('Référence bancaire requise')} />}
                                  <Button size="sm" variant="primary" icon={CheckCircle2}
                                    disabled={item.method === 'bank' && reference.trim().length < 2}
                                    onClick={() => setManualTarget(item)}>
                                    <StaticText source="Confirmer payé hors plateforme" />
                                  </Button>
                                </div>
                              )}
                            </td>
                            <td><Badge tone={itemStatus.tone}>{t(itemStatus.label)}</Badge></td>
                          </tr>
                        );
                      })}
                      {!currentRun.items.length && <tr><td colSpan={4}><EmptyState icon={Banknote} title={<StaticText source="Aucune ligne dans ce lot" />} /></td></tr>}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </Card>
        </div>
      )}

      <Modal
        open={Boolean(editEmployee)}
        onClose={() => setEditEmployee(null)}
        title={<StaticText source="Coordonnées de paie" />}
        description={editEmployee ? `${editEmployee.name} · ${editEmployee.role}` : undefined}
        footer={<>
          <Button variant="ghost" onClick={() => setEditEmployee(null)}><StaticText source="Fermer" /></Button>
          <Button variant="primary" icon={Save} loading={saveProfile.isPending} onClick={() => saveProfile.mutate()}><StaticText source="Enregistrer" /></Button>
        </>}
      >
        <div className="form-grid">
          <Field label={<StaticText source="Montant de référence" />} className="span-2" hint={<StaticText source="Montant indicatif réutilisé dans le formulaire de lot; il peut être modifié avant chaque confirmation." />}>
            <Input type="number" min="0" step={decimals ? `0.${'0'.repeat(Math.max(0, decimals - 1))}1` : '1'} value={profileForm.baseAmount}
              onChange={(event) => setProfileForm({ ...profileForm, baseAmount: event.target.value })} />
          </Field>
          <Field label={<StaticText source="Opérateur Mobile Money" />} className="span-2">
            <Select value={profileForm.mobileMoneyOperator} onChange={(event) => setProfileForm({ ...profileForm, mobileMoneyOperator: event.target.value })}>
              <option value="">{t('Sélectionner un opérateur')}</option>
              {team.data?.operators.map((operator) => <option key={operator.code} value={operator.code}>{operator.label}</option>)}
            </Select>
          </Field>
          <Field label={<StaticText source="Numéro Mobile Money" />} className="span-2"
            hint={editEmployee?.mobileMoneyPhoneHint ? `${t('Numéro enregistré')}: ${editEmployee.mobileMoneyPhoneHint}. ${t('Laissez vide pour le conserver.')}` : t('Le numéro sera chiffré et ne sera plus affiché en clair.')}
          >
            <Input type="tel" autoComplete="off" value={profileForm.mobileMoneyPhone}
              onChange={(event) => setProfileForm({ ...profileForm, mobileMoneyPhone: event.target.value, clearMobileMoney: false })}
              placeholder={t('Ex. +242 06 012 34 56')} />
          </Field>
          {editEmployee?.mobileMoneyConfigured && <label className="row gap-8 span-2">
            <input type="checkbox" checked={profileForm.clearMobileMoney}
              onChange={(event) => setProfileForm({ ...profileForm, clearMobileMoney: event.target.checked, mobileMoneyPhone: '' })} />
            <span><StaticText source="Supprimer le numéro Mobile Money enregistré" /></span>
          </label>}
          <Field label={<StaticText source="Banque" />} className="span-2">
            <Input value={profileForm.bankName} onChange={(event) => setProfileForm({ ...profileForm, bankName: event.target.value })} maxLength={120} />
          </Field>
          <Field label={<StaticText source="Compte bancaire" />} className="span-2"
            hint={editEmployee?.bankAccountHint ? `${t('Compte enregistré')}: ${editEmployee.bankAccountHint}. ${t('Laissez vide pour le conserver.')}` : t('Utilisé uniquement pour les virements externes suivis manuellement.')}
          >
            <Input autoComplete="off" value={profileForm.bankAccount}
              onChange={(event) => setProfileForm({ ...profileForm, bankAccount: event.target.value, clearBankAccount: false })}
              placeholder={t('Saisir le numéro de compte')} />
          </Field>
          {editEmployee?.bankConfigured && <label className="row gap-8 span-2">
            <input type="checkbox" checked={profileForm.clearBankAccount}
              onChange={(event) => setProfileForm({ ...profileForm, clearBankAccount: event.target.checked, bankAccount: '' })} />
            <span><StaticText source="Supprimer le compte bancaire enregistré" /></span>
          </label>}
        </div>
      </Modal>

      <ConfirmDialog
        open={confirmRun}
        onClose={() => setConfirmRun(false)}
        onConfirm={() => confirm.mutate()}
        loading={confirm.isPending || processingRun}
        danger={false}
        title={currentRun?.fundingSource === 'wallet' ? <StaticText source="Envoyer les paiements Mobile Money ?" /> : <StaticText source="Valider ce lot externe ?" />}
        description={currentRun ? currentRun.fundingSource === 'wallet'
          ? `${t('Vous confirmez')} ${currentRun.items.length} ${t('paiement(s) pour')} ${money(currentRun.totalMinor, currentRun.currency, decimals)}. ${t('Monerails recevra les payouts immédiatement; cette action ne peut pas être annulée.')}`
          : `${t('Vous confirmez')} ${currentRun.items.length} ${t('lignes pour')} ${money(currentRun.totalMinor, currentRun.currency, decimals)}. ${t('Aucun fonds ne sera transféré par la plateforme; vous devrez enregistrer les paiements après confirmation externe.')}`
          : undefined}
        confirmLabel={currentRun?.fundingSource === 'wallet' ? <StaticText source="Confirmer et envoyer" /> : <StaticText source="Confirmer le lot" />}
      />

      <ConfirmDialog
        open={cancelRun}
        onClose={() => setCancelRun(false)}
        onConfirm={() => cancel.mutate()}
        loading={cancel.isPending}
        title={<StaticText source="Annuler ce lot de paie ?" />}
        description={<StaticText source="Le lot sera conservé dans l’historique, mais ses lignes non payées ne pourront plus être envoyées." />}
        confirmLabel={<StaticText source="Annuler le lot" />}
      />

      <ConfirmDialog
        open={Boolean(manualTarget)}
        onClose={() => setManualTarget(null)}
        onConfirm={() => manualPaid.mutate()}
        loading={manualPaid.isPending}
        danger={false}
        title={<StaticText source="Confirmer le paiement externe ?" />}
        description={manualTarget ? `${t('Je confirme que')} ${manualTarget.name} ${t('a reçu')} ${money(manualTarget.amountMinor, manualTarget.currency, decimals)} ${t('hors plateforme par')} ${t(payoutMethodLabel(manualTarget.method))}. ${t('Cette attestation sera journalisée.')}` : undefined}
        confirmLabel={<StaticText source="Confirmer payé" />}
      />
    </div>
  );
}
