/** Types partagés par les écrans du module financier (module 2). */

export type Money = { minor: number; major: number };

export type FeePlanItem = {
  id: string; label: string; amountMinor: number; amount: number; dueOffsetDays: number;
};

export type FeePlan = {
  id: string; name: string; year: string; level: string | null; classId: string | null;
  className: string | null; currency: string; totalMinor: number; total: number;
  installments: number; firstDueDate: string | null; status: 'actif' | 'archive';
  notes: string | null; createdAt: string; items: FeePlanItem[]; invoiceCount: number;
};

export type Discount = {
  id: string; name: string; kind: 'pourcentage' | 'montant'; value: number;
  percent: number | null; scholarship: boolean; reason: string | null;
  status: 'actif' | 'archive'; usage: number; createdAt: string;
};

export type InvoiceItem = {
  id: string; label: string; amountMinor: number; paidMinor: number;
  dueDate: string | null; position: number; settled: boolean;
};

export type InvoicePayment = {
  id: string; reference: string; amountMinor: number; amount: number;
  method: string; status?: 'paye' | 'rembourse' | string; paidAt: string | null; createdAt: string;
};

export type Invoice = {
  id: string; reference: string; studentId: string; studentName: string | null;
  matricule: string | null; className: string | null; planId: string | null;
  planName: string | null; itemLabel?: string | null; year: string | null; currency: string;
  discountId: string | null; discountName: string | null;
  grossMinor: number; discountMinor: number; netMinor: number; paidMinor: number;
  balanceMinor: number; gross: number; discount: number; net: number; paid: number;
  balance: number; decimals: number; status: 'emise' | 'partielle' | 'payee' | 'annulee';
  issuedAt: string | null; dueDate: string | null; createdAt: string;
};

export type InvoiceStats = {
  total: number; netMinor: number; paidMinor: number; balanceMinor: number;
  net: number; paid: number; balance: number; payees: number; partielles: number;
  enRetard: number; tauxRecouvrement: number;
};

export type FinanceSettings = {
  currency: string; dunningEnabled: boolean; automaticDunningEnabled: boolean; blockReportsOnDebt: boolean;
  debtThresholdMinor: number; installmentDefault: number;
  /** Encaissement en ligne : toggle décidé par la direction. */
  onlineCollection: boolean; onlineNote: string | null;
};

/** Frais d'inscription réglés en ligne par les familles. */
export type AdmissionFee = {
  amountMinor: number; note: string | null; required: boolean; currency: string;
};

export type Withdrawal = {
  id: string; reference: string; amountMinor: number; feeMinor: number; netMinor: number;
  currency: string; method: 'mobile_money' | 'bank'; destination: string;
  provider: string | null; externalRef: string | null; operator: string | null;
  country: string | null; recipientName: string | null; failureCode: string | null;
  status: 'demandee' | 'validee' | 'payee' | 'refusee';
  note: string | null; createdAt: string; processedAt: string | null;
};

export type Wallet = {
  schoolId: string; schoolName: string | null; currency: string;
  creditsMinor: number; providerNetMinor: number; providerFundsAvailableMinor: number;
  unreconciledMinor: number; reservedMinor: number; availableMinor: number;
  payoutOperator: string | null; payoutFeeBps: number | null; payoutFeeSource: string | null;
  policy: { minMinor: number };
  withdrawals: Withdrawal[];
  movements: { id: string; kind: 'encaissement' | 'retrait'; label: string; reference: string; amountMinor: number; currency: string; at: string; studentName?: string | null; invoiceReference?: string | null; planName?: string | null; provider?: string | null }[];
  onlineCollection: boolean;
};

export type MomoProvider = { code: 'monerails'; label: string; configured: boolean; mode: 'reel' | 'simulation' };

export type MomoIntent = {
  id: string; reference: string; provider: string; msisdn: string | null;
  amountMinor: number; principalMinor?: number; operator?: string | null; amount: number; currency: string;
  status: 'en_attente' | 'paye' | 'echec'; externalRef: string | null;
  invoiceId: string | null; studentName: string | null; createdAt: string; confirmedAt: string | null;
};

export type DunningUpcoming = Invoice & { stage: string };

export type DunningSent = {
  id: string; invoiceId: string; invoiceReference: string; studentName: string;
  stage: string; deliveryMode: 'manual' | 'automatic'; channel: string;
  status: string; emailStatus: string | null; smsStatus: string | null;
  error: string | null; body: string | null; createdAt: string; sentAt: string | null; canRetry: boolean;
};

export type Cashbook = {
  date: string; currency: string; totalMinor: number; total: number; count: number;
  methods: { method: string; count: number; totalMinor: number; total: number }[];
  payments: {
    id: string; reference: string; studentName: string; method: string; type: string;
    amount: number; paidAt: string | null;
  }[];
  session: {
    id: string; status: 'ouverte' | 'fermee'; openingMinor: number; expectedMinor: number;
    countedMinor: number; differenceMinor: number; openedBy: string | null;
    closedBy: string | null; openedAt: string; closedAt: string | null; notes: string | null;
  } | null;
  history?: { date: string; status: string; expectedMinor: number; countedMinor: number; differenceMinor: number }[];
};

export const INVOICE_STATUS: Record<string, { label: string; tone: 'success' | 'warning' | 'danger' | 'neutral' | 'info' }> = {
  emise: { label: 'Émise', tone: 'info' },
  partielle: { label: 'Partielle', tone: 'warning' },
  payee: { label: 'Payée', tone: 'success' },
  annulee: { label: 'Annulée', tone: 'neutral' },
};

export const MOMO_STATUS: Record<string, { label: string; tone: 'success' | 'warning' | 'danger' }> = {
  en_attente: { label: 'En attente', tone: 'warning' },
  paye: { label: 'Payé', tone: 'success' },
  echec: { label: 'Échec', tone: 'danger' },
};
