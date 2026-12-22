import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import JsBarcode from 'jsbarcode';
import { GraduationCap, Lock, ShieldCheck } from 'lucide-react';
import type { SchoolCard } from '../lib/types';
import { cardDocumentLabel, cardDocumentType, cardPersonLabel } from '../lib/card-vocabulary';
import { MASK, usePermissions } from '../lib/permissions';
import { StaticText } from './static-text';


/**
 * Carte d'identité scolaire — proportions carte bancaire (85,6 × 54 mm).
 *
 * · Recto : identité, classe/filière, matricule, validité, QR code et Code 128.
 * · Verso  : conditions d'usage, vérification publique, zones de signature.
 *
 * La carte respecte le cloisonnement des données : un profil qui n'a pas le
 * droit de voir l'état civil ou les coordonnées du tuteur voit un cadenas et
 * des points de suspension à la place de la valeur.
 */

type CardSide = 'front' | 'back';

export function StudentIdCard({
  card, size = 'md', side = 'front', className = '',
}: {
  card: SchoolCard;
  size?: 'md' | 'sm';
  side?: CardSide;
  className?: string;
}) {
  const barcodeRef = useRef<SVGSVGElement>(null);
  const { can } = usePermissions();
  const code = card.cardCode ?? card.matricule;
  const fullName = `${card.firstName} ${card.lastName}`.toUpperCase();
  const initials = `${card.firstName?.[0] ?? ''}${card.lastName?.[0] ?? ''}`.toUpperCase();
  const group = card.className
    ?? (card.programName ? `${card.programName}${card.academicLevel ? ` · ${card.academicLevel}` : ''}` : 'Non affecté');
  const documentType = cardDocumentType(card);
  const kind = cardPersonLabel(documentType);

  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const verifyUrl = card.cardCode ? `${origin}/verifier/${encodeURIComponent(card.cardCode)}` : origin;

  useEffect(() => {
    if (side !== 'front' || !barcodeRef.current) return;
    try {
      JsBarcode(barcodeRef.current, code, {
        format: 'CODE128',
        displayValue: false,
        height: 28,
        width: 2,
        margin: 0,
        background: 'transparent',
        lineColor: '#0a1f1b',
      });
    } catch {
      /* code non encodable : le QR code reste disponible */
    }
  }, [code, size, side]);

  if (side === 'back') {
    return (
      <article className={`idc idc-${size} idc-back ${className}`} aria-label={`Verso de la carte de ${fullName}`}>
        <div className="idc-mag" aria-hidden />

        <div className="idc-back-body">
          <div className="idc-rules">
            <h4>{<StaticText source={"Conditions d’utilisation"} />}</h4>
            <ul>
              <li>{<StaticText source={"Cette carte est strictement personnelle et non transférable."} />}</li>
              <li>{<StaticText source={"Elle est exigée à l’entrée et lors de tout pointage de présence."} />}</li>
              <li>{<StaticText source={"En cas de perte ou de vol, prévenez sans délai l’administration."} />}</li>
            </ul>
          </div>

          <div className="idc-verify">
            <div className="idc-verify-qr">
              <QRCodeSVG value={verifyUrl} size={size === 'sm' ? 46 : 58} level="M"
                bgColor="#ffffff" fgColor="#0a1f1b" marginSize={0} />
            </div>
            <div className="idc-verify-text">
              <em>{<StaticText source={"Vérification"} />}</em>
              <span>{<StaticText source={"Scannez pour contrôler l’authenticité de cette carte."} />}</span>
              <b>{shortHost(origin)}/verifier</b>
            </div>
          </div>
        </div>

        <div className="idc-sign">
          <div className="idc-sign-holder">
            <span>{<StaticText source={"Signature du titulaire"} />}</span>
          </div>
          <div className="idc-sign-issuer">
            {card.signature && <img className="idc-signature" src={card.signature} alt="" />}
            {card.signerName && <b title={card.signerName}>{card.signerName}</b>}
            <span>{card.signerTitle || "Le Chef d'établissement"}</span>
          </div>
          <div className="idc-sign-stamp">
            {card.stamp
              ? <img className="idc-stamp" src={card.stamp} alt="" />
              : <span>{<StaticText source={"Cachet de l’établissement"} />}</span>}
          </div>
        </div>

        <footer className="idc-foot">
          <span><ShieldCheck size={11} />{<StaticText source={" Émise par "} />}{card.platformName ?? 'School Net Academy'}</span>
          <span>{card.schoolShort} · {card.schoolYear}</span>
        </footer>
      </article>
    );
  }

  return (
    <article className={`idc idc-${size} ${className}`} aria-label={`Carte scolaire de ${fullName}`}>
      <div className="idc-sheen" aria-hidden />

      <header className="idc-head">
        <div className="idc-brand">
          {card.logo
            ? <span className="idc-mark idc-mark-logo"><img src={card.logo} alt="" /></span>
            : <span className="idc-mark"><GraduationCap size="1.3em" /></span>}
          <span className="idc-brand-text">
            <span className="idc-school" title={card.schoolName}>{card.schoolName}</span>
            <span className="idc-kind"><StaticText source={cardDocumentLabel(documentType)} />{' · '}{card.platformName ?? 'School Net Academy'}
            </span>
          </span>
        </div>
        <span className="idc-year">
          <em>{<StaticText source={"Année"} />}</em>
          <strong>{card.schoolYear}</strong>
        </span>
      </header>

      <div className="idc-main">
        <div className="idc-photo">
          {card.photo
            ? <img src={card.photo} alt="" />
            : <span aria-hidden>{initials || '—'}</span>}
        </div>

        <div className="idc-fields">
          <div className="idc-name" title={fullName}>{fullName}</div>
          <div className="idc-role" title={`${kind} · ${group}`}><StaticText source={kind} /> · {group}</div>

          <dl className="idc-lines">
            <Field label={<StaticText source={"Matricule"} />} value={card.matricule} mono />
            <Field
              label={<StaticText source={"Naissance"} />}
              value={card.birthDate ? formatShort(card.birthDate) : null}
              locked={!can('personal')}
            />
            <Field label={<StaticText source={"Carte"} />} value={card.cardCode ?? 'à émettre'} locked={!can('badge')} mono />
            <Field label={<StaticText source={"Validité"} />} value={formatValidity(card.validFrom, card.validUntil)} />
          </dl>
        </div>

        <div className="idc-code">
          <div className="idc-qr">
            <QRCodeSVG
              value={verifyUrl}
              size={size === 'sm' ? 60 : 78}
              level="M"
              bgColor="#ffffff"
              fgColor="#0a1f1b"
              marginSize={0}
            />
          </div>
          <span className="idc-code-text">{code}</span>
        </div>
      </div>

      <div className="idc-strip" aria-hidden>
        <svg ref={barcodeRef} />
      </div>

      <footer className="idc-foot">
        <span><ShieldCheck size={11} />{<StaticText source={" Carte propriété de "} />}{card.schoolName}</span>
        <span>{card.platformShort ?? 'SNA'} · {card.city}</span>
      </footer>
    </article>
  );
}

function Field({ label, value, locked = false, mono = false }: {
  label: ReactNode; value: string | null; locked?: boolean; mono?: boolean;
}) {
  return (
    <div className={`idc-line${locked ? ' is-locked' : ''}`}>
      <dt>{label}</dt>
      <dd className={mono ? 'mono' : undefined}>
        {locked
          ? <><Lock size={9} aria-hidden /> <span title="Information réservée à votre profil" data-sna-i18n-title={"Information réservée à votre profil"}>{MASK}</span></>
          : (value ?? '—')}
      </dd>
    </div>
  );
}

function formatShort(value: string) {
  const date = new Date(`${value.slice(0, 10)}T00:00:00`);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' }).format(date);
}

function formatValidity(validFrom: string, validUntil: string) {
  const compact = (value: string) => {
    const date = new Date(`${value.slice(0, 10)}T00:00:00`);
    return Number.isNaN(date.getTime())
      ? value
      : new Intl.DateTimeFormat('fr-FR', { day: '2-digit', month: '2-digit', year: '2-digit' }).format(date);
  };
  return `${compact(validFrom)}–${compact(validUntil)}`;
}

function shortHost(origin: string) {
  try { return new URL(origin).host; } catch { return 'schoolnetacademy.com'; }
}
