import { useEffect, useState } from 'react';
import { translate as translateStaticUI, useLanguage as useLanguageForStaticUI } from '../lib/language';

const pad = (value: number) => String(value).padStart(2, '0');

/** Date et heure en heure de Brazzaville, pour les échéances affichées aux élèves et au public. */
export const brazzavilleDate = (iso: string) => new Date(Date.parse(iso)).toLocaleString('fr-FR', {
  timeZone: 'Africa/Brazzaville', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit',
});

/**
 * Compte à rebours centré jusqu'à une échéance du serveur. `offsetMs` corrige l'horloge du téléphone.
 * À zéro, `onElapsed` est appelé une fois : la page relit alors l'état (la publication se fait à la lecture).
 */
export function ExamCountdown({ label, target, offsetMs, elapsedText, onElapsed }: {
  label: string; target: string; offsetMs: number; elapsedText: string; onElapsed: () => void;
}) {
  const language = useLanguageForStaticUI();
  const __snaT = (text: string, values?: Readonly<Record<string, string | number>>) => translateStaticUI(language, text, values);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);
  const remaining = Date.parse(target) - (now + offsetMs);
  const elapsed = remaining <= 0;
  useEffect(() => {
    if (elapsed) onElapsed();
  }, [elapsed]);
  const total = Math.max(0, Math.floor(remaining / 1000));
  const days = Math.floor(total / 86_400);
  const clock = `${pad(Math.floor((total % 86_400) / 3600))}:${pad(Math.floor((total % 3600) / 60))}:${pad(total % 60)}`;
  return (
    <div className="exam-countdown" role="timer" aria-label={label}>
      <span className="exam-countdown-label">{label}</span>
      {elapsed ? (
        <strong className="exam-countdown-elapsed">{elapsedText}</strong>
      ) : (
        <strong className="exam-countdown-value">
          {days > 0 ? `${__snaT('{count} j', { count: days })} ` : ''}{clock}
        </strong>
      )}
      <span className="exam-countdown-date">{brazzavilleDate(target)} ({__snaT('heure de Brazzaville')})</span>
    </div>
  );
}
