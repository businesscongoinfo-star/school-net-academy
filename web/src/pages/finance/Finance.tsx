import { useLanguage as useLanguageForStaticUI, translate as translateStaticUI } from '../../lib/language';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { Banknote, BookOpenCheck, Landmark, Percent, ReceiptText, Settings2, BellRing, Wallet } from 'lucide-react';
import { get } from '../../lib/api';
import { PageHeader, Tabs } from '../../components/ui';
import { OverviewTab } from './OverviewTab';
import { PlansTab } from './PlansTab';
import { DiscountsTab } from './DiscountsTab';
import { CashbookTab } from './CashbookTab';
import { DunningTab } from './DunningTab';
import { SettingsTab } from './SettingsTab';
import { WalletTab } from './WalletTab';
import type { FinanceSettings, InvoiceStats, MomoProvider } from './types';

type TabId = 'apercu' | 'frais' | 'remises' | 'caisse' | 'relances' | 'encaissements' | 'reglages';

const TABS: { id: TabId; label: string; icon: typeof BellRing }[] = [
  { id: 'apercu', label: 'Factures & échéanciers', icon: ReceiptText },
  { id: 'frais', label: 'Plans de frais', icon: BookOpenCheck },
  { id: 'remises', label: 'Remises & bourses', icon: Percent },
  { id: 'caisse', label: 'Caisse du jour', icon: Landmark },
  { id: 'relances', label: 'Relances & paiements en ligne', icon: BellRing },
  { id: 'encaissements', label: 'Encaissements & retraits', icon: Wallet },
  { id: 'reglages', label: 'Réglages financiers', icon: Settings2 },
];

/**
 * Module 2 — paiements avancés.
 * Un seul écran, six onglets : factures et échéanciers, plans de frais,
 * remises et bourses, caisse journalière, relances et paiements en ligne, réglages.
 */
export function Finance() {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(__snaLanguage, text);
  const [searchParams, setSearchParams] = useSearchParams();
  const current = (searchParams.get('onglet') as TabId) || 'apercu';
  const tab: TabId = TABS.some((item) => item.id === current) ? current : 'apercu';

  const settings = useQuery({
    queryKey: ['finance', 'settings'],
    queryFn: () => get<{
      settings: FinanceSettings; providers: MomoProvider[];
      wallet?: { availableMinor: number; currency: string };
      admissionFee?: { amountMinor: number; note: string | null; required: boolean; currency: string };
    }>('/finance/settings'),
  });
  const invoices = useQuery({
    queryKey: ['finance', 'invoices', 'resume'],
    queryFn: () => get<{ stats: InvoiceStats }>('/finance/invoices'),
  });

  const stats = invoices.data?.stats;

  function change(next: TabId) {
    const params = new URLSearchParams(searchParams);
    params.set('onglet', next);
    setSearchParams(params, { replace: true });
  }

  return (
    <>
      <PageHeader
        title={__snaT("Paiements avancés")}
        subtitle="Plans de frais, échéanciers, encaissements partiels, reçus numérotés, caisse et mobile money."
      />

      <Tabs
        className="mb-16"
        options={TABS.map((item) => ({ value: item.id, label: item.label }))}
        value={tab}
        onChange={change}
      />

      {tab === 'apercu' && <OverviewTab stats={stats} currency={settings.data?.settings.currency ?? 'XAF'} />}
      {tab === 'frais' && <PlansTab settings={settings.data?.settings ?? null} />}
      {tab === 'remises' && <DiscountsTab currency={settings.data?.settings.currency ?? 'XAF'} />}
      {tab === 'caisse' && <CashbookTab currency={settings.data?.settings.currency ?? 'XAF'} />}
      {tab === 'relances' && <DunningTab settings={settings.data?.settings ?? null} />}
      {tab === 'encaissements' && (
        <WalletTab
          onlineCollection={Boolean(settings.data?.settings.onlineCollection)}
          onEnable={() => change('reglages')}
        />
      )}
      {tab === 'reglages' && (
        <SettingsTab
          settings={settings.data?.settings ?? null}
          providers={settings.data?.providers ?? []}
          admissionFee={settings.data?.admissionFee ?? null}
        />
      )}

      <div className="m-card-note mt-16" style={{ display: 'flex', gap: 10, alignItems: 'center', color: 'var(--muted)', fontSize: 12.5 }}>
        <Banknote size={15} />
        Les montants sont calculés et stockés en entiers (plus petite unité de la devise) : aucun arrondi flottant.
      </div>
    </>
  );
}
