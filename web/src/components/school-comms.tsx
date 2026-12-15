import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { ArrowRight, Award, MessageSquarePlus, MessagesSquare, ShieldAlert, LifeBuoy } from 'lucide-react';
import { get } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useLanguage, translate } from '../lib/language';
import { Badge, Button, Card, EmptyState, StatCard } from './ui';
import { formatDateTime } from '../lib/format';

/**
 * Blocs de communication partagés par les tableaux de bord.
 *
 * `MessagesCard` : l'état de la messagerie école ↔ familles (non lus, derniers
 * fils, accès direct à l'écriture). `PublicationsCard` : les résultats publiés
 * par l'école, avec la moyenne et le rang de chaque enfant côté famille.
 */

type Inbox = {
  items: {
    id: string; subject: string; category: string; categoryLabel: string; status: string;
    lastMessageAt: string | null; lastMessagePreview: string | null;
    staffUnread: number; parentUnread: number; createdByName: string | null;
  }[];
  stats: { total: number; ouverts: number; nonLus: number; securite: number };
  unread: number;
};

export function MessagesCard({ compact = false }: { compact?: boolean }) {
  const language = useLanguage();
  const t = (source: string, values?: Readonly<Record<string, string | number>>) => translate(language, source, values);
  const { user } = useAuth();
  const isParent = user?.role === 'parent';
  const inbox = useQuery({
    queryKey: ['messages', 'ouvert', 'dashboard'],
    queryFn: () => get<Inbox>('/messages?status=ouvert'),
    staleTime: 30_000,
    retry: false,
  });
  if (inbox.isError) return null;
  const stats = inbox.data?.stats;
  const items = (inbox.data?.items ?? []).slice(0, compact ? 2 : 3);

  return (
    <Card>
      <div className="card-head">
        <div>
          <h3>{t('Messagerie')}</h3>
          <p className="card-sub">
            {isParent ? t('Écrivez au support, à la direction ou à la sécurité') : t('Demandes des familles')}
          </p>
        </div>
        <Badge tone={(stats?.nonLus ?? 0) > 0 ? 'info' : 'neutral'} dot>
          {t('{count} message(s) non lu(s)', { count: stats?.nonLus ?? 0 })}
        </Badge>
      </div>
      <div className="card-body">
        {!items.length ? (
          <EmptyState
            icon={MessagesSquare}
            title={isParent ? t('Aucun message en cours') : t('Aucune demande en cours')}
            description={isParent ? t('Posez votre question : l’école répond ici, par e-mail et par SMS.') : t('Les familles peuvent écrire depuis leur espace.')}
            action={<Link to="/app/messages"><Button variant="secondary" icon={MessageSquarePlus}>{t('Ouvrir la messagerie')}</Button></Link>}
          />
        ) : (
          <div className="stack-10">
            {items.map((item) => (
              <Link key={item.id} to="/app/messages" className="row gap-10" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
                <div style={{ minWidth: 0 }}>
                  <div className="cell-main" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {item.subject}
                  </div>
                  <div className="muted-xs">
                    {t(item.categoryLabel)} · {formatDateTime(item.lastMessageAt)}
                  </div>
                </div>
                {(isParent ? item.parentUnread : item.staffUnread) > 0 && <Badge tone="info" dot>{t('nouveau')}</Badge>}
              </Link>
            ))}
            <div className="row gap-8 mt-8">
              <Link to="/app/messages"><Button variant="primary" icon={ArrowRight}>{t('Répondre')}</Button></Link>
              {isParent && <Link to="/app/messages"><Button variant="ghost" icon={LifeBuoy}>{t('Support')}</Button></Link>}
            </div>
          </div>
        )}
      </div>
    </Card>
  );
}

type Publication = {
  id: string; term: string; className: string | null; title: string;
  recipients: number; publishedAt: string; publishedByName: string | null;
};

type PublicationsResponse = {
  items: Publication[];
  children: { studentId: string; name: string; term: string; average: number | null; rank: number | null; classSize: number }[];
  canPublish: boolean;
};

export function PublicationsCard() {
  const language = useLanguage();
  const t = (source: string, values?: Readonly<Record<string, string | number>>) => translate(language, source, values);
  const { user } = useAuth();
  const isParent = user?.role === 'parent';
  const query = useQuery({
    queryKey: ['publications', 'dashboard'],
    queryFn: () => get<PublicationsResponse>('/grades/publications'),
    staleTime: 60_000,
    retry: false,
  });
  if (query.isError) return null;
  const latest = query.data?.items?.[0] ?? null;
  const children = query.data?.children ?? [];
  const average = children.find((child) => child.average !== null) ?? null;

  return (
    <Card>
      <div className="card-head">
        <div>
          <h3>{isParent ? t('Résultats publiés') : t('Publication des résultats')}</h3>
          <p className="card-sub">
            {latest
              ? `${t(latest.term)}${latest.className ? ` · ${latest.className}` : ''} · ${t('publié le {date}', { date: formatDateTime(latest.publishedAt) })}`
              : t('Aucun trimestre publié pour l’instant')}
          </p>
        </div>
        <Badge tone={latest ? 'success' : 'warning'} dot>{latest ? t('Publié') : t('En attente')}</Badge>
      </div>
      <div className="card-body">
        {isParent ? (
          average ? (
            <div className="grid grid-3">
              <StatCard label={t('Moyenne')} icon={Award} value={`${average.average?.toFixed(2)}/20`} />
              <StatCard label={t('Rang')} icon={Award} tone="violet" value={average.rank ? `${average.rank}/${average.classSize}` : '—'} />
              <StatCard label={t('Trimestre')} icon={Award} tone="info" value={t(average.term)} />
            </div>
          ) : (
            <p className="muted-xs">
              {latest
                ? t('Les notes de votre enfant sont visibles dans « Résultats ».')
                : t('Vous serez prévenu par e-mail et SMS dès que l’école publie les résultats.')}
            </p>
          )
        ) : (
          <p className="muted-xs">
            {latest
              ? t('{count} famille(s) prévenue(s) par e-mail et SMS le {date}.', { count: latest.recipients, date: formatDateTime(latest.publishedAt) })
              : t('Publiez les résultats : chaque famille reçoit la moyenne et le rang par e-mail et SMS.')}
          </p>
        )}
        <div className="row gap-8 mt-8 wrap">
          <Link to="/app/resultats"><Button variant="secondary" icon={Award}>{isParent ? t('Voir les notes') : t('Résultats & publication')}</Button></Link>
          {isParent && (
            <Link to="/app/messages"><Button variant="ghost" icon={ShieldAlert}>{t('Signaler un problème')}</Button></Link>
          )}
        </div>
      </div>
    </Card>
  );
}
