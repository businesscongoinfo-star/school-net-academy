import { ExamCountdown } from './exam-countdown';
import { translate as translateStaticUI, useLanguage as useLanguageForStaticUI } from '../lib/language';

export type NationalResultItem = {
  candidateId: string;
  candidateCode: string;
  examName: string;
  examYear: number;
  countryName: string;
  endAt: string | null;
  average: number;
  decision: 'admis' | 'ajourne';
  mention: string;
  pdfUrl: string;
};

export type NationalResultsPayload = { serverNow: string; closesAt: string | null; items: NationalResultItem[] };

/**
 * Résultats d'examens nationaux de l'élève : compte à rebours centré, un relevé PDF par résultat.
 * La section disparaît de l'espace dès que la consultation est fermée (relecture à l'échéance).
 */
export function NationalResultsPanel({ data, offsetMs, onRefresh }: {
  data: NationalResultsPayload; offsetMs: number; onRefresh: () => void;
}) {
  const language = useLanguageForStaticUI();
  const __snaT = (text: string, values?: Readonly<Record<string, string | number>>) => translateStaticUI(language, text, values);
  const comma = (value: number) => value.toFixed(2).replace('.', ',');

  return (
    <section className="nx-student" aria-labelledby="nx-student-title">
      <header className="nx-student-head">
        <p className="nx-eyebrow">{__snaT('Examens nationaux')}</p>
        <h1 id="nx-student-title">{__snaT('Mes résultats')}</h1>
        <p className="muted">{__snaT('Votre relevé PDF est créé automatiquement à la publication. Il reste téléchargeable jusqu’à la fin de la consultation.')}</p>
      </header>

      {data.closesAt && (
        <div className="nx-card nx-card-center">
          <ExamCountdown
            label={__snaT('Fermeture de la consultation dans')}
            target={data.closesAt}
            offsetMs={offsetMs}
            elapsedText={__snaT('La consultation est fermée.')}
            onElapsed={onRefresh}
          />
        </div>
      )}

      <div className="nx-results">
        {data.items.map((item) => {
          const admitted = item.decision === 'admis';
          return (
            <article key={item.candidateId} className="nx-card nx-result-card">
              <p className="nx-eyebrow">{item.examName} {item.examYear} · {item.countryName}</p>
              <p className="small muted">{__snaT('Code candidat')} : <code>{item.candidateCode}</code></p>
              <div className="nx-average" aria-label={`${__snaT('Moyenne')} ${comma(item.average)} / 20`}>
                {comma(item.average)}<span> / 20</span>
              </div>
              <p className="nx-mention">{item.mention}</p>
              <span className={`nx-decision ${admitted ? 'is-admis' : 'is-ajourne'}`}>{admitted ? __snaT('Admis') : __snaT('Ajourné')}</span>
              <a className="btn btn-primary nx-download" href={item.pdfUrl} download>{__snaT('Télécharger le relevé PDF')}</a>
            </article>
          );
        })}
      </div>
    </section>
  );
}
