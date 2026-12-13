import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { KeyRound, Save, Settings2, ShieldCheck, Smartphone, Wallet } from 'lucide-react';
import { put, ApiError } from '../../lib/api';
import { formatMoney } from '../../lib/format';
import { Badge, Button, Card, Field, Input, SectionHead, Select } from '../../components/ui';
import { useToast } from '../../components/toast';
import type { FinanceSettings, MomoProvider } from './types';

const CURRENCIES = ['XAF', 'XOF', 'EUR', 'USD', 'CDF', 'GNF', 'MAD'];

export function SettingsTab({
  settings, providers, admissionFee,
}: {
  settings: FinanceSettings | null; providers: MomoProvider[];
  admissionFee?: { amountMinor: number; note: string | null; required: boolean; currency: string } | null;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [form, setForm] = useState({
    currency: 'XAF', dunningEnabled: true, blockReportsOnDebt: false, threshold: '0', installments: '3',
    onlineCollection: false,
  });
  // Frais d'inscription : montant, libellé et caractère obligatoire.
  const [feeForm, setFeeForm] = useState({ amount: '0', note: '', required: false });
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!settings) return;
    setForm({
      currency: settings.currency,
      dunningEnabled: settings.dunningEnabled,
      blockReportsOnDebt: settings.blockReportsOnDebt,
      threshold: String(settings.debtThresholdMinor),
      installments: String(settings.installmentDefault),
      onlineCollection: Boolean(settings.onlineCollection),
    });
  }, [settings]);

  useEffect(() => {
    if (!admissionFee) return;
    setFeeForm({
      amount: String(admissionFee.amountMinor),
      note: admissionFee.note ?? '',
      required: Boolean(admissionFee.required),
    });
  }, [admissionFee]);

  const save = useMutation({
    mutationFn: () => put('/finance/settings', {
      currency: form.currency,
      dunningEnabled: form.dunningEnabled,
      blockReportsOnDebt: form.blockReportsOnDebt,
      debtThresholdMinor: Number(form.threshold) || 0,
      installmentDefault: Number(form.installments) || 3,
      onlineCollection: form.onlineCollection,
    }),
    onSuccess: () => {
      toast.success('Réglages enregistrés', 'Les prochaines factures et relances en tiendront compte.');
      queryClient.invalidateQueries({ queryKey: ['finance'] });
    },
    onError: (mutationError: ApiError) => setError(mutationError.message),
  });

  const saveFee = useMutation({
    mutationFn: () => put('/finance/admission-fee', {
      amountMinor: Number(feeForm.amount) || 0,
      note: feeForm.note || null,
      required: feeForm.required,
    }),
    onSuccess: () => {
      toast.success('Frais d’inscription enregistrés', 'Les familles verront ce montant sur leur dossier.');
      queryClient.invalidateQueries({ queryKey: ['finance'] });
    },
    onError: (mutationError: ApiError) => setError(mutationError.message),
  });

  return (
    <>
      <div className="grid-2" style={{ alignItems: 'start' }}>
        <Card>
          <SectionHead title="Réglages financiers" action={<Settings2 size={16} />} />
          <div className="form-grid">
            <Field label="Devise de l’établissement" htmlFor="sCurrency">
              <Select id="sCurrency" value={form.currency} onChange={(event) => setForm({ ...form, currency: event.target.value })}>
                {CURRENCIES.map((code) => <option key={code} value={code}>{code}</option>)}
              </Select>
            </Field>
            <Field label="Échéances par défaut" htmlFor="sInstallments">
              <Input id="sInstallments" type="number" min={1} max={24} value={form.installments}
                onChange={(event) => setForm({ ...form, installments: event.target.value })} />
            </Field>

            <label className="row gap-8 span-2" htmlFor="sDunning" style={{ cursor: 'pointer' }}>
              <input id="sDunning" type="checkbox" checked={form.dunningEnabled}
                onChange={(event) => setForm({ ...form, dunningEnabled: event.target.checked })} />
              <span>Relances automatiques à J-7, J et J+7 (SMS + notification in-app)</span>
            </label>

            <label className="row gap-8 span-2" htmlFor="sOnline" style={{ cursor: 'pointer' }}>
              <input id="sOnline" type="checkbox" checked={form.onlineCollection}
                onChange={(event) => setForm({ ...form, onlineCollection: event.target.checked })} />
              <span>
                <strong>Encaisser les paiements en ligne</strong> — les familles règlent les frais d’inscription
                (Mobile Money ou carte) directement sur votre compte.
              </span>
            </label>

            <label className="row gap-8 span-2" htmlFor="sBlock" style={{ cursor: 'pointer' }}>
              <input id="sBlock" type="checkbox" checked={form.blockReportsOnDebt}
                onChange={(event) => setForm({ ...form, blockReportsOnDebt: event.target.checked })} />
              <span>Bloquer les bulletins en cas d’impayé (option désactivée par défaut)</span>
            </label>

            <Field label="Seuil d’impayé bloquant (unités mineures)" htmlFor="sThreshold" className="span-2">
              <Input id="sThreshold" type="number" min={0} step={1000} value={form.threshold}
                onChange={(event) => setForm({ ...form, threshold: event.target.value })} />
            </Field>
            <p className="muted-xs span-2">
              Seuil actuel : {formatMoney(Number(form.threshold) || 0)}. La devise n’a pas de sous-unité pour le
              franc CFA : 1 FCFA = 1 unité mineure.
            </p>
            {error && (
              <div className="form-alert span-2">
                {error}
              </div>
            )}
            <div className="span-2">
              <Button variant="primary" icon={Save} loading={save.isPending} onClick={() => { setError(null); save.mutate(); }}>
                Enregistrer les réglages
              </Button>
            </div>
          </div>
        </Card>

        <Card>
          <SectionHead title="Frais d’inscription en ligne" action={<Wallet size={16} />} />
          <div className="form-grid">
            <Field label="Montant des frais" hint="0 = aucun frais demandé à la famille">
              <Input type="number" min={0} step={500} value={feeForm.amount}
                onChange={(event) => setFeeForm({ ...feeForm, amount: event.target.value })} />
            </Field>
            <Field label="Libellé affiché">
              <Input value={feeForm.note} onChange={(event) => setFeeForm({ ...feeForm, note: event.target.value })}
                placeholder="Frais de dossier non remboursables" />
            </Field>
            <label className="row gap-8 span-2" htmlFor="sFeeRequired" style={{ cursor: 'pointer' }}>
              <input id="sFeeRequired" type="checkbox" checked={feeForm.required}
                onChange={(event) => setFeeForm({ ...feeForm, required: event.target.checked })} />
              <span>Rendre ces frais obligatoires avant l’étude du dossier</span>
            </label>
          </div>
          <p className="muted-xs">
            Montant actuel : <strong>{formatMoney(Number(feeForm.amount) || 0)}</strong>. C’est ce montant que la
            famille paie en ligne depuis son dossier ; l’argent arrive sur votre solde, retirable dans
            « Encaissements & retraits ».
          </p>
          <Button variant="primary" icon={Save} loading={saveFee.isPending} onClick={() => saveFee.mutate()}>
            Enregistrer les frais
          </Button>

          <SectionHead title="Connecteurs Mobile Money" action={<Smartphone size={16} />} />
          <div className="stack-12">
            {providers.map((provider) => (
              <div key={provider.code} className="row gap-12" style={{ alignItems: 'center', justifyContent: 'space-between' }}>
                <div>
                  <div className="cell-main">{provider.label}</div>
                  <div className="muted-xs">
                    {provider.configured ? 'Clés opérateur configurées côté serveur' : 'Aucune clé : mode simulation'}
                  </div>
                </div>
                <Badge tone={provider.configured ? 'success' : 'warning'}>{provider.mode === 'reel' ? 'Réel' : 'Simulation'}</Badge>
              </div>
            ))}
          </div>

          <SectionHead title="Configuration côté serveur" />
          <ul className="muted-xs" style={{ paddingLeft: 18, lineHeight: 1.8 }}>
            <li><code>MOMO_MTN_BASE_URL</code>, <code>MOMO_MTN_API_USER</code>, <code>MOMO_MTN_API_KEY</code>, <code>MOMO_MTN_SUBSCRIPTION_KEY</code></li>
            <li><code>MOMO_AIRTEL_BASE_URL</code>, <code>MOMO_AIRTEL_CLIENT_ID</code>, <code>MOMO_AIRTEL_CLIENT_SECRET</code></li>
            <li><code>MOMO_ORANGE_BASE_URL</code>, <code>MOMO_ORANGE_CLIENT_ID</code>, <code>MOMO_ORANGE_CLIENT_SECRET</code></li>
            <li><code>MOMO_WEBHOOK_SECRET</code> — signature HMAC-SHA256 des webhooks</li>
          </ul>
          <p className="muted-xs mt-8" style={{ display: 'flex', gap: 6, alignItems: 'flex-start' }}>
            <KeyRound size={14} /> Aucun secret n’est stocké en base ni affiché : le serveur lit uniquement
            l’environnement. Sans clé, les demandes restent en simulation et ne déplacent pas d’argent.
          </p>

          <SectionHead title="Sécurité" />
          <p className="muted-xs" style={{ display: 'flex', gap: 6, alignItems: 'flex-start' }}>
            <ShieldCheck size={14} />
            Webhooks publics vérifiés par signature, montant contrôlé, référence d’intention relue en base et
            rattachée à une seule école. Toute action sensible (facture, encaissement, relance, caisse, mobile money)
            est journalisée dans le journal d’audit.
          </p>
        </Card>
      </div>
    </>
  );
}
