import { StaticText } from './static-text';
/** Couverture Mobile Money publiée par Monerails, distincte de l'activation réelle. */
export const MONERAILS_COVERAGE: { region: string; countries: [string, string][] }[] = [
  { region: 'Afrique centrale', countries: [
    ['CM', 'Cameroun'], ['GA', 'Gabon'], ['TD', 'Tchad'], ['CG', 'Congo-Brazzaville'],
    ['CF', 'République centrafricaine'], ['CD', 'RD Congo'],
  ] },
  { region: 'Afrique de l’Ouest', countries: [
    ['CI', 'Côte d’Ivoire'], ['SN', 'Sénégal'], ['BJ', 'Bénin'], ['TG', 'Togo'],
    ['BF', 'Burkina Faso'], ['GH', 'Ghana'], ['NG', 'Nigeria'], ['GN', 'Guinée'],
    ['GW', 'Guinée-Bissau'], ['GM', 'Gambie'], ['ML', 'Mali'], ['NE', 'Niger'],
  ] },
  { region: 'Afrique de l’Est', countries: [
    ['KE', 'Kenya'], ['UG', 'Ouganda'], ['TZ', 'Tanzanie'], ['RW', 'Rwanda'],
  ] },
];

export function MonerailsCoverage({ schoolCountry, openByDefault = true }: { schoolCountry?: string | null; openByDefault?: boolean }) {
  const code = (schoolCountry ?? '').toUpperCase();
  const country = MONERAILS_COVERAGE.flatMap((group) => group.countries).find(([id]) => id === code);
  return <details className="payment-coverage" open={openByDefault || undefined}>
    <summary>{<StaticText source={"Pays annoncés par Monerails pour le Mobile Money (22)"} />}</summary>
    <div className="payment-coverage-body">
      {MONERAILS_COVERAGE.map((group) => <div key={group.region}>
        <strong>{group.region}</strong><p>{group.countries.map(([, name]) => name).join(' · ')}</p>
      </div>)}
      {code && <p><strong>{<StaticText source={"Pays de l’établissement :"} />}</strong> {country ? country[1] : `${code} — hors de cette liste Mobile Money`}.</p>}
      <p>{<StaticText source={"Liste indicative publiée par Monerails. Les opérateurs, moyens de paiement et la disponibilité effective dépendent du pays de l’établissement, de son activation et du contrat du prestataire ; cette liste ne confirme pas qu’un paiement est disponible."} />}</p>
      <a href="https://monerails.com/" target="_blank" rel="noopener noreferrer">{<StaticText source={"Vérifier la couverture Monerails"} />}</a>
    </div>
  </details>;
}
