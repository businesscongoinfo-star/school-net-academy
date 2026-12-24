import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, MessageSquarePlus, Quote, Send } from 'lucide-react';
import { ApiError, get, post } from '../lib/api';
import { useLanguage, translate } from '../lib/language';
import { Button, Input, Textarea } from './ui';

export type PublicTestimonial = {
  id: string;
  authorName: string;
  authorRole: string | null;
  schoolName: string | null;
  countryCode: string | null;
  message: string;
  publishedAt: string | null;
};

const MIN_MESSAGE = 40;
const MAX_MESSAGE = 1200;

/**
 * Témoignages de l'accueil. Seuls les témoignages approuvés par la
 * super-administration sont chargés ; la section reste visible pour inviter
 * les utilisateurs à écrire.
 */
export function TestimonialsSection({ direction, lang }: { direction: 'ltr' | 'rtl'; lang: string }) {
  const language = useLanguage();
  const t = (text: string, values?: Readonly<Record<string, string | number>>) => translate(language, text, values);
  const [open, setOpen] = useState(false);
  const [sent, setSent] = useState(false);
  const items = useQuery({
    queryKey: ['public', 'testimonials'],
    queryFn: () => get<{ items: PublicTestimonial[] }>('/testimonials/public'),
    staleTime: 5 * 60_000,
    retry: 1,
  });
  const list = items.data?.items ?? [];

  return (
    <section className="lp-section lp-testimonials-section" dir={direction} id="temoignages" lang={lang} data-lp-reveal>
      <div className="lp-section-inner lp-testimonials-inner">
        <div className="lp-eyebrow-sm">{t('Témoignages')}</div>
        <h2 className="lp-testimonials-title">{t('Ce que disent les écoles qui utilisent School Net Academy')}</h2>

        {list.length > 0 ? (
          <div className="lp-testimonials-grid">
            {list.map((item) => (
              <figure className="lp-testimonial-card" key={item.id}>
                <Quote size={20} className="lp-testimonial-quote" aria-hidden="true" />
                <blockquote>{item.message}</blockquote>
                <figcaption>
                  <strong>{item.authorName}</strong>
                  {(item.authorRole || item.schoolName) && (
                    <span>{[item.authorRole, item.schoolName].filter(Boolean).join(' · ')}</span>
                  )}
                </figcaption>
              </figure>
            ))}
          </div>
        ) : (
          <p className="lp-testimonials-empty">{t('Les premiers témoignages apparaîtront ici après relecture par notre équipe.')}</p>
        )}

        {sent ? (
          <div className="testimonial-done">
            <CheckCircle2 size={17} />
            <div>
              <strong>{t('Merci pour votre témoignage')}</strong>
              <p className="small">{t('Il a bien été reçu. Il sera publié après relecture par notre équipe, si nous le validons.')}</p>
            </div>
          </div>
        ) : open ? (
          <TestimonialForm onSent={() => { setSent(true); setOpen(false); }} onCancel={() => setOpen(false)} />
        ) : (
          <Button variant="secondary" icon={MessageSquarePlus} onClick={() => setOpen(true)}>
            {t('Partager mon témoignage')}
          </Button>
        )}
      </div>
    </section>
  );
}

function TestimonialForm({ onSent, onCancel }: { onSent: () => void; onCancel: () => void }) {
  const language = useLanguage();
  const t = (text: string, values?: Readonly<Record<string, string | number>>) => translate(language, text, values);
  const [authorName, setAuthorName] = useState('');
  const [authorRole, setAuthorRole] = useState('');
  const [schoolName, setSchoolName] = useState('');
  const [authorEmail, setAuthorEmail] = useState('');
  const [message, setMessage] = useState('');
  const [consent, setConsent] = useState(false);
  // Champ piège : invisible pour les personnes, rempli par certains robots.
  const [website, setWebsite] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    if (message.trim().length < MIN_MESSAGE) {
      setError(t('Votre témoignage doit contenir au moins {count} caractères.', { count: MIN_MESSAGE }));
      return;
    }
    if (!consent) {
      setError(t('Vous devez autoriser la publication de votre témoignage.'));
      return;
    }
    setPending(true);
    try {
      await post<{ ok: boolean }>('/testimonials', {
        authorName: authorName.trim(),
        authorRole: authorRole.trim() || null,
        schoolName: schoolName.trim() || null,
        authorEmail: authorEmail.trim().toLowerCase(),
        message: message.trim(),
        consentPublication: true,
        website,
      });
      onSent();
    } catch (err) {
      setError(err instanceof ApiError ? t(err.message) : t('Envoi impossible. Réessayez plus tard.'));
    } finally {
      setPending(false);
    }
  }

  return (
    <form className="testimonial-form" onSubmit={submit} noValidate>
      <div className="testimonial-form-grid">
        <label className="testimonial-field">
          <span>{t('Votre nom')}</span>
          <Input value={authorName} maxLength={80} required onChange={(event) => setAuthorName(event.target.value)} />
        </label>
        <label className="testimonial-field">
          <span>{t('Votre fonction')}</span>
          <Input value={authorRole} maxLength={80} placeholder={t('Directrice, enseignant, parent…')} onChange={(event) => setAuthorRole(event.target.value)} />
        </label>
        <label className="testimonial-field">
          <span>{t('Établissement')}</span>
          <Input value={schoolName} maxLength={120} onChange={(event) => setSchoolName(event.target.value)} />
        </label>
        <label className="testimonial-field">
          <span>{t('Adresse e-mail (privée, pour vous joindre)')}</span>
          <Input type="email" value={authorEmail} maxLength={160} required onChange={(event) => setAuthorEmail(event.target.value)} />
        </label>
      </div>
      <label className="testimonial-field">
        <span>{t('Votre témoignage')}</span>
        <Textarea
          rows={5}
          value={message}
          maxLength={MAX_MESSAGE}
          required
          onChange={(event) => setMessage(event.target.value)}
          placeholder={t('Qu’est-ce que School Net Academy a changé dans votre quotidien ?')}
        />
        <small className="muted">{t('{count} / {max} caractères', { count: message.length, max: MAX_MESSAGE })}</small>
      </label>
      <label className="checkbox testimonial-consent">
        <input type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)} />
        <span>{t('J’autorise School Net Academy à publier mon témoignage, mon nom, ma fonction et mon établissement après relecture. Mon adresse e-mail ne sera pas publiée.')}</span>
      </label>
      <div className="testimonial-honeypot" aria-hidden="true">
        <label>
          {t('Ne pas remplir')}
          <input tabIndex={-1} autoComplete="off" value={website} onChange={(event) => setWebsite(event.target.value)} />
        </label>
      </div>
      {error && <p className="error-text">{error}</p>}
      <div className="testimonial-actions">
        <Button variant="ghost" onClick={onCancel} disabled={pending}>{t('Annuler')}</Button>
        <Button type="submit" variant="primary" icon={pending ? undefined : Send} loading={pending} disabled={!consent}>
          {t('Envoyer mon témoignage')}
        </Button>
      </div>
    </form>
  );
}
