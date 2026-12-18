import { useEffect, useRef, useState } from 'react';
import JsBarcode from 'jsbarcode';
import { QRCodeSVG } from 'qrcode.react';
import { FileCheck2, Printer, QrCode } from 'lucide-react';
import { Button } from './ui';

export type ReceiptDocumentData = {
  number: string;
  kind: 'fee' | 'resource';
  label: string;
  studentName?: string | null;
  buyerName?: string | null;
  invoiceReference?: string | null;
  amountMinor: number;
  feeMinor: number;
  totalMinor: number;
  currency: string;
  method?: string | null;
  status?: 'paye' | 'rembourse' | string;
  issuedAt?: string | null;
  schoolName: string;
  verificationToken: string;
};

const ZERO_DECIMAL_CURRENCIES = new Set(['XAF', 'XOF', 'XPF', 'FCFA', 'CDF', 'JPY', 'KRW']);
const THREE_DECIMAL_CURRENCIES = new Set(['KWD', 'BHD', 'OMR', 'JOD', 'TND', 'LYD']);

export function formatReceiptAmount(minor: number, currency: string) {
  const code = currency.toUpperCase();
  const digits = THREE_DECIMAL_CURRENCIES.has(code) ? 3 : ZERO_DECIMAL_CURRENCIES.has(code) ? 0 : 2;
  return `${new Intl.NumberFormat('fr-FR', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(minor / (10 ** digits))} ${currency}`;
}

function printableDate(value?: string | null) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : new Intl.DateTimeFormat('fr-FR', {
    dateStyle: 'long', timeStyle: 'short',
  }).format(date);
}

export function ReceiptDocument({ receipt }: { receipt: ReceiptDocumentData }) {
  const barcodeRef = useRef<SVGSVGElement>(null);
  const [barcodeError, setBarcodeError] = useState('');
  const refunded = receipt.status === 'rembourse';
  const verifyUrl = `${window.location.origin}/verifier/recu/${encodeURIComponent(receipt.verificationToken)}`;

  useEffect(() => {
    if (!barcodeRef.current) return;
    try {
      JsBarcode(barcodeRef.current, receipt.number, {
        format: 'CODE128',
        displayValue: true,
        font: 'monospace',
        fontSize: 13,
        fontOptions: 'bold',
        textMargin: 5,
        lineColor: '#123a32',
        background: '#ffffff',
        width: 1.7,
        height: 58,
        margin: 5,
      });
      setBarcodeError('');
    } catch {
      setBarcodeError('Code-barres indisponible. Le numéro officiel reste indiqué ci-dessus.');
    }
  }, [receipt.number]);

  return (
    <section className="receipt-document" aria-label={`Reçu ${receipt.number}`}>
      <header className="receipt-document-head">
        <div className="receipt-document-school"><span className="receipt-icon"><FileCheck2 size={21} /></span><span><strong>{receipt.schoolName}</strong><small>JUSTIFICATIF DE PAIEMENT</small></span></div>
        <span className={`receipt-paid-status${refunded ? ' is-refunded' : ''}`}><span /> {refunded ? 'Paiement remboursé' : 'Paiement confirmé'}</span>
      </header>
      <div className="receipt-document-main">
        <div className="receipt-document-summary"><span>Numéro officiel</span><strong>{receipt.number}</strong><small>{printableDate(receipt.issuedAt)}</small></div>
        <div className="receipt-document-grid">
          <div><span>Objet</span><strong>{receipt.label}</strong></div>
          {receipt.studentName && <div><span>Élève / étudiant</span><strong>{receipt.studentName}</strong></div>}
          {receipt.buyerName && <div><span>Acheteur</span><strong>{receipt.buyerName}</strong></div>}
          {receipt.invoiceReference && <div><span>Facture</span><strong>{receipt.invoiceReference}</strong></div>}
          {receipt.method && <div><span>Moyen de paiement</span><strong>{receipt.method}</strong></div>}
        </div>
        <div className="receipt-document-amounts"><div><span>Montant affecté</span><strong>{formatReceiptAmount(receipt.amountMinor, receipt.currency)}</strong></div>{receipt.feeMinor > 0 && <div><span>Frais de paiement</span><strong>{formatReceiptAmount(receipt.feeMinor, receipt.currency)}</strong></div>}<div className="receipt-total"><span>Total payé</span><strong>{formatReceiptAmount(receipt.totalMinor, receipt.currency)}</strong></div></div>
        <div className="receipt-barcode-block">
          <div><strong>Code-barres Code 128</strong><small>Scanner pour lire le numéro officiel du reçu</small></div>
          <svg ref={barcodeRef} className="receipt-linear-barcode" role="img" aria-label={`Code-barres du reçu ${receipt.number}`} />
          {barcodeError && <small role="status" className="receipt-document-error">{barcodeError}</small>}
        </div>
        <div className="receipt-verification"><div className="receipt-qr">{receipt.verificationToken ? <QRCodeSVG value={verifyUrl} size={112} level="M" marginSize={2} bgColor="#ffffff" fgColor="#123a32" title="Code QR de vérification du reçu" /> : <QrCode size={48} />}</div><div><strong>Authentifier ce reçu</strong><p>Scannez ce QR pour vérifier le numéro, le montant, l’établissement et le statut du paiement.</p><a href={verifyUrl} target="_blank" rel="noreferrer">Ouvrir la vérification publique</a></div><span className="receipt-check-seal" aria-label="Émis par School Net Academy">SN<br />✓</span></div>
      </div>
      <footer className="receipt-document-foot"><span>{refunded ? 'Paiement remboursé : ce reçu ne certifie plus un règlement actif.' : 'Document émis automatiquement après confirmation du paiement.'}</span><div><Button variant="primary" size="sm" icon={Printer} onClick={() => window.print()}>Imprimer / enregistrer en PDF</Button></div></footer>
    </section>
  );
}
