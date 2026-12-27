import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, BellRing, CheckCheck, CreditCard, Megaphone, Sparkles, UserPlus, Volume2, VolumeX, X } from 'lucide-react';
import { del, get, post } from '../lib/api';
import { relativeTime } from '../lib/format';
import type { NotificationItem } from '../lib/types';
import { StaticText } from './static-text';
import { useToast } from './toast';
import { flashTitle, isAlarmEnabled, playAlarm, setAlarmEnabled, stopFlash } from '../lib/notification-alarm';



const ICONS: Record<string, typeof Bell> = {
  paiement: CreditCard,
  inscription: UserPlus,
  annonce: Megaphone,
  systeme: Sparkles,
  equipe: Sparkles,
};

export function NotificationsBell() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [soundOn, setSoundOn] = useState(() => isAlarmEnabled());
  const ref = useRef<HTMLDivElement>(null);
  const toast = useToast();
  // Identifiants déjà connus : seule une notification réellement nouvelle sonne.
  const seenIds = useRef<Set<string> | null>(null);

  const { data } = useQuery({
    queryKey: ['notifications'],
    queryFn: () => get<{ items: NotificationItem[]; unread: number }>('/notifications'),
    // Rafraîchissement rapide : une notification arrive en quelques secondes, même sans recharger la page.
    refetchInterval: 20_000,
    refetchOnWindowFocus: true,
  });

  useEffect(() => {
    const items = data?.items;
    if (!items) return;
    if (seenIds.current === null) {
      // Premier chargement : on mémorise sans sonner (les anciennes ne doivent pas réveiller la personne).
      seenIds.current = new Set(items.map((item) => item.id));
      return;
    }
    const fresh = items.filter((item) => !seenIds.current!.has(item.id) && !item.readAt);
    items.forEach((item) => seenIds.current!.add(item.id));
    if (fresh.length === 0) return;
    playAlarm();
    flashTitle(data?.unread ?? fresh.length);
    const first = fresh[0];
    toast.info(first.title, fresh.length > 1 ? `${fresh.length} nouvelles notifications` : first.body ?? undefined);
  }, [data, toast]);

  useEffect(() => {
    if (open) stopFlash();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onClick = (event: MouseEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onClick);
    return () => document.removeEventListener('mousedown', onClick);
  }, [open]);

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ['notifications'] });

  const markRead = useMutation({
    mutationFn: (id: string) => post(`/notifications/${id}/read`, {}),
    onSuccess: invalidate,
  });
  const readAll = useMutation({
    mutationFn: () => post('/notifications/read-all', {}),
    onSuccess: invalidate,
  });
  const remove = useMutation({
    mutationFn: (id: string) => del(`/notifications/${id}`),
    onSuccess: invalidate,
  });

  const items = data?.items ?? [];
  const unread = data?.unread ?? 0;

  return (
    <div className="notif-wrap" ref={ref}>
      <button
        type="button"
        className="icon-btn"
        aria-label={`Notifications${unread ? ` (${unread} non lues)` : ''}`}
        title="Notifications" data-sna-i18n-title={"Notifications"}
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
      >
        {unread > 0 ? <BellRing size={17} className="notif-ring" /> : <Bell size={17} />}
        {unread > 0 && <span className="notif-dot">{unread > 9 ? '9+' : unread}</span>}
      </button>

      {open && (
        <div className="notif-panel" role="dialog" aria-label="Notifications" data-sna-i18n-aria-label={"Notifications"}>
          <div className="notif-head">
            <strong>{<StaticText source={"Notifications"} />}</strong>
            <div className="row gap-6">
              {unread > 0 && (
                <button type="button" className="link-btn" onClick={() => readAll.mutate()}>
                  <CheckCheck size={13} />{<StaticText source={" Tout lire"} />}</button>
              )}
              <button
                type="button"
                className="icon-btn"
                aria-pressed={soundOn}
                aria-label={soundOn ? 'Désactiver la sonnerie' : 'Activer la sonnerie'}
                title={soundOn ? 'Sonnerie activée' : 'Sonnerie désactivée'}
                onClick={() => {
                  const next = !soundOn;
                  setAlarmEnabled(next);
                  setSoundOn(next);
                  if (next) playAlarm();
                }}
              >
                {soundOn ? <Volume2 size={14} /> : <VolumeX size={14} />}
              </button>
              <button type="button" className="icon-btn" onClick={() => setOpen(false)} aria-label="Fermer" data-sna-i18n-aria-label={"Fermer"}>
                <X size={14} />
              </button>
            </div>
          </div>
          <div className="notif-list">
            {!items.length && (
              <div className="notif-empty">
                <Bell size={18} />
                <p className="small muted">{<StaticText source={"Aucune notification pour l'instant."} />}</p>
              </div>
            )}
            {items.map((item) => {
              const Icon = ICONS[item.kind] ?? Bell;
              return (
                <div key={item.id} className={`notif-item${item.readAt ? '' : ' unread'}`}>
                  <button
                    type="button"
                    className="notif-main"
                    onClick={() => {
                      if (!item.readAt) markRead.mutate(item.id);
                      if (item.link) {
                        setOpen(false);
                        navigate(item.link);
                      }
                    }}
                  >
                    <span className="notif-icon"><Icon size={14} /></span>
                    <span className="grow">
                      <strong>{item.title}</strong>
                      {item.body && <span className="small muted notif-body">{item.body}</span>}
                      <span className="tiny muted">{relativeTime(item.createdAt)}</span>
                    </span>
                  </button>
                  <button
                    type="button"
                    className="icon-btn danger"
                    aria-label="Supprimer la notification" data-sna-i18n-aria-label={"Supprimer la notification"}
                    onClick={() => remove.mutate(item.id)}
                  >
                    <X size={12} />
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
