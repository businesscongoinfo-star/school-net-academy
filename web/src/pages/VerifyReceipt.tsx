import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { BadgeCheck, FileCheck2, Lock, ShieldAlert, ShieldCheck } from 'lucide-react';
import { Logo } from '../components/logo';
import { formatReceiptAmount } from '../components/ReceiptDocument';
import { useAuth } from '../lib/auth';
import { formatDateTime } from '../lib/format';

type ReceiptVerification = {
  verified: boolean;
  reason: string;
  message?: string;
  receipt?: {
    number: string; kind: 'fee' | 'resource'; label: string; invoiceReference: string | null;
    amountMinor: number; feeMinor: number; totalMinor: number; currency: string;
    status: string; issuedAt: string | null;
  };
  school?: { name: string };
  checkedAt?: string;
  notice?: string;
};

export function VerifyReceipt() {
  const { token = '' } = useParams();
  const { user } = useAuth();
  const [state, setState] = useState<{ loading: boolean; data: ReceiptVerification | null; error: string | null }>({
    loading: true, data: null, error: null,
  });

  useEffect(() => {
    let active = true;
    setState({ loading: true, data: null, error: null });
    fetch(`/api/verify/receipt/${encodeURIComponent(token)}`, {
      credentials: 'same-origin', headers: { Accept: 'application/json' },
    }).then(async (response) => ({ body: await response.json() as ReceiptVerification, ok: response.ok }))
      .then(({ body }) => { if (active) setState({ loading: false, data: body, error: null }); })
      .catch(() => { if (active) setState({ loading: false, data: null, error: 'Vérification momentanément indisponible.' }); });
    return () => { active = false; };
  }, [token]);

  useEffect(() => {
    const meta = document.createElement('meta');
    meta.name = 'robots'; meta.content = 'noindex, nofollow'; document.head.appendChild(meta);
    document.title = 'Vérification de reçu · School Net Academy';
    return () => { meta.remove(); };
  }, []);

  const receipt = state.data?.receipt;
  const valid = Boolean(state.data?.verified && receipt?.status === 'paye');
  const refunded = state.data?.reason === 'refunded' || receipt?.status === 'rembourse';

  return <div className="verify-page receipt-verify-page">
    <header className="verify-nav">
      <Link to="/" aria-label="Accueil School Net Academy"><Logo /></Link>
      <Link to={user ? '/app' : '/connexion'} className="verify-nav-link">{user ? 'Mon espace' : 'Se connecter'}</Link>
    </header>
    <main className="verify-main">
      <div className="verify-eyebrow"><ShieldCheck size={14} /> Contrôle d’authenticité du reçu</div>
      {state.loading && <div className="verify-card is-loading" aria-busy="true">
        <div className="skeleton" style={{ height: 18, width: '40%' }} />
        <div className="skeleton" style={{ height: 64, width: '100%', marginTop: 16 }} />
        <div className="skeleton" style={{ height: 14, width: '70%', marginTop: 16 }} />
      </div>}
      {!state.loading && state.error && <div className="verify-card">
        <span className="verify-status is-warning"><ShieldAlert size={16} /> Service indisponible</span>
        <p className="verify-message">{state.error}</p>
      </div>}
      {!state.loading && state.data && !receipt && <div className="verify-card">
        <span className={`verify-status ${state.data.reason === 'throttled' ? 'is-warning' : 'is-danger'}`}>
          <ShieldAlert size={16} /> {state.data.reason === 'throttled' ? 'Trop de vérifications' : 'Reçu non reconnu'}
        </span>
        <p className="verify-message">{state.data.message || 'Ce justificatif ne peut pas être authentifié.'}</p>
        <p className="verify-legal"><Lock size={13} /> Aucune information familiale n’est communiquée.</p>
      </div>}
      {!state.loading && state.data && receipt && <div className={`verify-card receipt-verify-card${valid ? ' is-valid' : ' is-invalid'}`}>
        <span className={`verify-status ${valid ? 'is-success' : refunded ? 'is-warning' : 'is-danger'}`}>
          {valid ? <BadgeCheck size={16} /> : <ShieldAlert size={16} />}
          {valid ? 'Paiement authentifié' : refunded ? 'Paiement remboursé' : 'Paiement non confirmé'}
        </span>
        <div className="receipt-verify-heading"><span className="receipt-icon"><FileCheck2 size={21} /></span><div>
          <h1>Reçu {receipt.number}</h1><p>{state.data.school?.name || 'School Net Academy'}</p>
        </div></div>
        <dl className="verify-grid receipt-verify-grid">
          <div><dt>Statut</dt><dd>{valid ? 'Payé' : refunded ? 'Remboursé' : receipt.status}</dd></div>
          <div><dt>Objet</dt><dd>{receipt.label}</dd></div>
          {receipt.invoiceReference && <div><dt>Facture</dt><dd>{receipt.invoiceReference}</dd></div>}
          <div><dt>Montant affecté</dt><dd>{formatReceiptAmount(receipt.amountMinor, receipt.currency)}</dd></div>
          {receipt.feeMinor > 0 && <div><dt>Frais de paiement</dt><dd>{formatReceiptAmount(receipt.feeMinor, receipt.currency)}</dd></div>}
          <div><dt>Total payé</dt><dd>{formatReceiptAmount(receipt.totalMinor, receipt.currency)}</dd></div>
          <div><dt>Émis / confirmé</dt><dd>{receipt.issuedAt ? formatDateTime(receipt.issuedAt) : '—'}</dd></div>
          <div><dt>Vérifié le</dt><dd>{state.data.checkedAt ? formatDateTime(state.data.checkedAt) : '—'}</dd></div>
        </dl>
        <p className="verify-legal"><Lock size={13} aria-hidden /> {state.data.notice || 'Vérification d’authenticité uniquement — aucune identité familiale n’est communiquée.'}</p>
      </div>}
      <p className="verify-foot">School Net Academy · Vérification publique de justificatif.</p>
    </main>
  </div>;
}
