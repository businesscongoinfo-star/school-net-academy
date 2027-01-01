import { useLanguage as useLanguageForStaticUI, translate as translateStaticUI } from '../lib/language';
import { useQuery } from '@tanstack/react-query';
import { CalendarClock, Landmark, Megaphone } from 'lucide-react';
import { get } from '../lib/api';
import { formatDate } from '../lib/format';
import { Card, EmptyState, PageHeader, TableSkeleton } from '../components/ui';

type MinistryExam = {
  title: string;
  sessionLabel: string;
  level: string | null;
  examDate: string;
  startTime: string | null;
  durationMinutes: number | null;
};
type MinistryAnnouncement = { title: string; body: string; publishedAt: string | null };
type MinistryFeed = {
  country: string | null;
  ministry: string | null;
  today: string;
  exams: MinistryExam[];
  announcements: MinistryAnnouncement[];
};

/**
 * Espace école : informations officielles publiées par le ministère de tutelle
 * (selon le pays de l'établissement). Lecture seule — calendrier des examens
 * nationaux publiés et annonces du pays.
 */
export function SchoolMinistry() {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string, values?: Readonly<Record<string, string | number>>) => translateStaticUI(__snaLanguage, text, values);
  const feed = useQuery({ queryKey: ['meta', 'ministry'], queryFn: () => get<MinistryFeed>('/meta/ministry') });

  if (feed.isLoading) return <TableSkeleton rows={4} cols={2} />;
  const data = feed.data;
  const hasContent = Boolean(data && (data.ministry || data.exams.length || data.announcements.length));

  return (
    <div className="stack gap-16 school-ministry">
      <PageHeader
        title={__snaT('Ministère de tutelle')}
        subtitle={__snaT('Informations officielles publiées par votre ministère.')}
      />

      {data?.ministry && (
        <div className="school-ministry-banner">
          <span className="school-ministry-emblem" aria-hidden="true"><Landmark size={22} /></span>
          <div>
            {data.country && <p className="school-ministry-eyebrow">{data.country}</p>}
            <strong>{data.ministry}</strong>
          </div>
        </div>
      )}

      {!hasContent ? (
        <Card className="card-pad">
          <EmptyState
            icon={Landmark}
            title={__snaT('Ministère de tutelle')}
            description={__snaT('Les informations de votre ministère apparaîtront ici dès leur publication.')}
          />
        </Card>
      ) : (
        <>
          <Card>
            <div className="card-head">
              <h3><CalendarClock size={16} aria-hidden="true" /> {__snaT('Calendrier des examens nationaux')}</h3>
            </div>
            <div className="card-body">
              {data!.exams.length === 0 ? (
                <p className="small muted">{__snaT('Aucun examen publié pour le moment.')}</p>
              ) : (
                <ul className="school-ministry-exams">
                  {data!.exams.map((exam, index) => (
                    <li key={`${exam.title}-${index}`}>
                      <div>
                        <strong>{exam.title}</strong>
                        <div className="tiny muted">{[exam.sessionLabel, exam.level].filter(Boolean).join(' · ')}</div>
                      </div>
                      <span className="school-ministry-date">
                        {formatDate(exam.examDate, true)}{exam.startTime ? ` · ${exam.startTime}` : ''}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </Card>

          <Card>
            <div className="card-head">
              <h3><Megaphone size={16} aria-hidden="true" /> {__snaT('Annonces officielles')}</h3>
            </div>
            <div className="card-body stack gap-12">
              {data!.announcements.length === 0 ? (
                <p className="small muted">{__snaT('Aucune annonce publiée pour le moment.')}</p>
              ) : (
                data!.announcements.map((announcement, index) => (
                  <article key={`${announcement.title}-${index}`} className="school-ministry-ann">
                    <h4>{announcement.title}</h4>
                    <p>{announcement.body}</p>
                    {announcement.publishedAt && (
                      <p className="tiny muted">{__snaT('Publié le {date}', { date: formatDate(announcement.publishedAt) })}</p>
                    )}
                  </article>
                ))
              )}
            </div>
          </Card>
        </>
      )}
    </div>
  );
}
