import { useEffect, useState } from 'react';
import { GraduationCap } from 'lucide-react';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../lib/auth';
import { get, post } from '../lib/api';
import { translate, useLanguage } from '../lib/language';
import type { PublicLanguage } from '../lib/public-languages';
import { StaticText } from '../components/static-text';
import { SupportLinks } from '../components/media-fields';
import type { MediaSupportFile } from '../lib/types';
import { ResourceShop } from './ResourceShop';
import { StudentHistoryReport } from '../components/student-history-report';
import { NationalResultsPanel, type NationalResultsPayload } from '../components/national-results-panel';
import { LearningTutor } from '../components/learning-tutor';
import { Dictionary } from '../components/dictionary';
import type { StudentFeeAccess, StudentHistoryResponse } from '../lib/types';


type Snapshot = {
  student: {
    id: string; firstName: string; lastName: string; matricule: string; level: string | null;
    studentType: 'eleve' | 'etudiant'; className: string | null; schoolName: string | null;
  };
  today: string;
  financialAccess: StudentFeeAccess;
  todaySchedule: { id: string; title: string; day: string; startTime: string; endTime: string; kind: string; room: string | null; className: string | null; programName: string | null }[];
  courses: { id: string; title: string; subject: string; description: string | null; coverUrl?: string | null; supports?: MediaSupportFile[] }[];
  lessons: { id: string; courseId: string; title: string; kind: string; durationMinutes: number; summary: string | null; resourceUrl: string | null; liveAt: string | null; meetingUrl: string | null }[];
  documents: { id: string; title: string; kind: string; fileName: string; mime: string; size: number; createdAt: string; source?: 'admission' | 'portail_etudiant'; url?: string }[];
  announcements: { id: string; title: string; body: string; category?: 'annonce' | 'communique'; publishedAt: string | null }[];
  tutorAvailable: boolean;
  dictionaryAvailable?: boolean;
};
type StudentThread = { id: string; subject: string; status: 'ouvert' | 'ferme'; lastMessagePreview: string | null; lastMessageAt: string | null; messageCount: number };
type StudentMessage = { id: string | null; body: string; authorName: string | null; authorRole: string; mine: boolean; createdAt: string };
type ThreadDetail = { thread: StudentThread; messages: StudentMessage[]; canReply: boolean };
const shell: React.CSSProperties = { maxWidth: 1040, margin: '0 auto', padding: '24px 18px 64px' };
const panel: React.CSSProperties = { background: 'white', border: '1px solid #e6e9ef', borderRadius: 14, padding: 16, marginTop: 16 };
const navButton: React.CSSProperties = { border: '1px solid #dce3ee', borderRadius: 12, padding: '10px 14px', background: 'white', color: '#252d40', fontWeight: 600, cursor: 'pointer' };
const LESSON_KIND_LABEL: Record<string, string> = {
  chapitre: 'Chapitre', lecon: 'Leçon', exercice: 'Exercice', quiz: 'Quiz', ressource: 'Ressource', live: 'Cours en direct',
};

function formatLiveAt(value: string | null | undefined, language: PublicLanguage) {
  if (!value) return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  const locale = language === 'fr' ? 'fr-FR' : language;
  return new Intl.DateTimeFormat(locale, {
    weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
  }).format(date);
}

export function StudentPortal() {
  const language = useLanguage();
  const t = (value: string, values?: Readonly<Record<string, string | number>>) => translate(language, value, values);
  const { user, loading, logout } = useAuth();
  const [params, setParams] = useSearchParams();
  const [data, setData] = useState<Snapshot | null>(null);
  const [error, setError] = useState('');
  const [history, setHistory] = useState<StudentHistoryResponse | null>(null);
  const [historyError, setHistoryError] = useState('');
  const [section, setSection] = useState(params.get('section') || 'accueil');
  const [threads, setThreads] = useState<StudentThread[]>([]);
  const [selected, setSelected] = useState('');
  const [thread, setThread] = useState<ThreadDetail | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [compose, setCompose] = useState(false);
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [reply, setReply] = useState('');
  const [messageError, setMessageError] = useState('');
  const [messageBusy, setMessageBusy] = useState(false);

  useEffect(() => {
    if (user?.role !== 'student') return;
    let live = true;
    get<Snapshot>('/student-portal/me').then((result) => { if (live) setData(result); })
      .catch((err: Error) => { if (live) setError(err.message); });
    return () => { live = false; };
  }, [user?.id, user?.role]);

  // Résultats d'examens nationaux : affichés seulement s'ils sont consultables (fermeture automatique).
  const [nationalResults, setNationalResults] = useState<NationalResultsPayload | null>(null);
  const [nationalOffset, setNationalOffset] = useState(0);
  const loadNationalResults = () => {
    get<NationalResultsPayload>('/student-portal/national-results').then((result) => {
      setNationalOffset(Date.parse(result.serverNow) - Date.now());
      setNationalResults(result);
    }).catch(() => setNationalResults(null));
  };
  useEffect(() => {
    if (user?.role !== 'student') return undefined;
    loadNationalResults();
    const id = window.setInterval(loadNationalResults, 60_000);
    return () => window.clearInterval(id);
  }, [user?.id, user?.role]);
  const nationalCount = nationalResults?.items.length ?? 0;

  useEffect(() => {
    if (user?.role !== 'student' || section !== 'dossier') return;
    let live = true;
    setHistory(null);
    setHistoryError('');
    get<StudentHistoryResponse>('/student-portal/history').then((result) => {
      if (live) setHistory(result);
    }).catch((err: Error) => { if (live) setHistoryError(err.message); });
    return () => { live = false; };
  }, [section, user?.id, user?.role]);

  useEffect(() => {
    const requested = params.get('section') || 'accueil';
    if (requested !== section) setSection(requested);
  }, [params, section]);

  useEffect(() => {
    if (data?.student.studentType !== 'eleve' || section !== 'boutique') return;
    setSection('accueil');
    const updated = new URLSearchParams(params);
    updated.delete('section');
    setParams(updated, { replace: true });
  }, [data?.student.studentType, params, section, setParams]);

  useEffect(() => {
    if (!data || data.tutorAvailable || section !== 'tuteur') return;
    setSection('accueil');
    const updated = new URLSearchParams(params);
    updated.delete('section');
    setParams(updated, { replace: true });
  }, [data, params, section, setParams]);

  useEffect(() => {
    if (user?.role !== 'student' || section !== 'messages') return;
    let live = true;
    get<{ items: StudentThread[] }>('/messages').then((result) => {
      if (!live) return;
      setThreads(result.items);
      setSelected((current) => current && result.items.some((item) => item.id === current) ? current : result.items[0]?.id ?? '');
    }).catch((err: Error) => { if (live) setMessageError(err.message); });
    return () => { live = false; };
  }, [section, user?.id, refresh]);

  useEffect(() => {
    if (!selected || section !== 'messages') { setThread(null); return; }
    let live = true;
    get<ThreadDetail>(`/messages/${selected}`).then((result) => { if (live) setThread(result); })
      .catch((err: Error) => { if (live) setMessageError(err.message); });
    return () => { live = false; };
  }, [selected, section, refresh]);

  function setPage(next: string) {
    setSection(next);
    const updated = new URLSearchParams(params);
    if (next === 'accueil') updated.delete('section'); else updated.set('section', next);
    setParams(updated, { replace: true });
    setMessageError('');
  }

  async function createMessage(event: React.FormEvent) {
    event.preventDefault(); setMessageError(''); setMessageBusy(true);
    try {
      const result = await post<{ thread: StudentThread }>('/messages', { subject: subject.trim(), category: 'scolarite', body: body.trim() });
      setSubject(''); setBody(''); setCompose(false); setSelected(result.thread.id); setRefresh((value) => value + 1);
    } catch (err) { setMessageError(t(err instanceof Error ? err.message : 'Envoi impossible.')); }
    finally { setMessageBusy(false); }
  }

  async function sendReply(event: React.FormEvent) {
    event.preventDefault(); if (!selected || !reply.trim()) return;
    setMessageError(''); setMessageBusy(true);
    try {
      await post(`/messages/${selected}/messages`, { body: reply.trim() });
      setReply(''); setRefresh((value) => value + 1);
    } catch (err) { setMessageError(t(err instanceof Error ? err.message : 'Envoi impossible.')); }
    finally { setMessageBusy(false); }
  }

  if (loading) return <main style={shell}>{t('Chargement de votre espace…')}</main>;
  if (!user) return <Navigate to="/connexion" replace />;
  if (user.role !== 'student') return <Navigate to="/app" replace />;
  const isSchoolChild = data?.student.studentType === 'eleve';
  const tabs = [
    ['accueil', 'Accueil'], ['cours', 'Mes cours'], ['dossier', 'Mon dossier'], ['documents', 'Documents'],
    ...(nationalCount ? [['resultats', 'Résultats d’examens']] : []),
    ...(data?.tutorAvailable ? [['tuteur', 'Tuteur pédagogique']] : []),
    ...(data?.dictionaryAvailable ? [['dictionnaire', 'Dictionnaire']] : []),
    ...(!isSchoolChild ? [['boutique', 'Boutique']] : []), ['messages', 'Messages'], ['annonces', 'Annonces'],
  ];
  return <main className="student-portal" style={shell} dir={language === 'ar' ? 'rtl' : 'ltr'}>
    <header className="sp-header">
      <div className="sp-brand">
        <span className="sp-emblem" aria-hidden="true"><GraduationCap size={24} strokeWidth={2.2} /></span>
        <div><strong>{<StaticText source={"School Net Academy"} />}</strong><p>{isSchoolChild ? t('Espace individuel de l’élève') : t('Espace étudiant universitaire')}{data?.student.schoolName ? ` · ${data.student.schoolName}` : ''}</p></div>
      </div>
      <button type="button" className="sp-logout" onClick={() => void logout()}>{t('Se déconnecter')}</button>
    </header>
    <nav className="sp-tabs" aria-label={t('Navigation de l’espace étudiant')}>
      {tabs.map(([key, label]) => <button key={key} type="button" className={`sp-tab${section === key ? ' is-active' : ''}`} aria-current={section === key ? 'page' : undefined} onClick={() => setPage(key)}>{t(label)}</button>)}
    </nav>
    {error && <p role="alert">{t(error)}</p>}
    {!data && !error && <p>{t('Chargement de votre espace…')}</p>}
    {data && (!data.financialAccess.allowed || data.financialAccess.status === 'derogation') && <section
      role={data.financialAccess.allowed ? 'status' : 'alert'}
      className={`sp-banner ${data.financialAccess.allowed ? 'is-ok' : 'is-alert'}`}>
      <h2>{data.financialAccess.allowed ? t('Dérogation temporaire active') : t('Accès suspendu : frais impayés')}</h2>
      <p>{data.financialAccess.allowed
        ? t('Votre établissement a autorisé temporairement l’accès malgré les frais impayés. La dérogation est valable jusqu’au {date}.', {
          date: data.financialAccess.override?.validUntil ?? '—',
        })
        : t('Des frais scolaires ou d’examen restent à régler. Vos cours, le tuteur pédagogique et le pointage par carte sont suspendus jusqu’à l’enregistrement du paiement ou à une dérogation de votre établissement.')}</p>
      <p><strong>{t('Catégories concernées')} : </strong>{data.financialAccess.categories.map((category) => t(category === 'examen' ? 'Examens' : 'Scolarité')).join(', ')}</p>
      {data.financialAccess.fees.some((fee) => fee.balanceMinor !== undefined) && <ul>
        {data.financialAccess.fees.map((fee, index) => <li key={`${fee.category}-${index}`}>
          {t(fee.label)} — {new Intl.NumberFormat(language === 'fr' ? 'fr-FR' : language).format((fee.balanceMinor ?? 0) /
            (['XAF', 'XOF', 'XPF', 'FCFA', 'CDF', 'JPY', 'KRW'].includes((fee.currency ?? 'XAF').toUpperCase()) ? 1 : 100))} {fee.currency ?? 'XAF'}
        </li>)}
      </ul>}
      {!data.financialAccess.allowed && <p>{t('Demandez à votre établissement de confirmer le paiement ou d’accorder une dérogation temporaire.')}</p>}
    </section>}
    {data && <>
      {section === 'accueil' && <>
        <section className="sp-hero">
          <p className="sp-hero-eyebrow">{t('Votre tableau de bord quotidien')}</p><h1>{t('Bonjour {name}', { name: data.student.firstName })}</h1>
          <p>{isSchoolChild
            ? t('Consultez vos cours, vos informations scolaires, vos documents et les annonces de votre établissement.')
            : t('Vos cours, documents, échanges et annonces universitaires sont réunis ici.')}</p>
          <p className="sp-hero-meta"><strong>{t('Matricule')} : {data.student.matricule}</strong> · {isSchoolChild
            ? (data.student.className ? t(data.student.className) : t('Classe non renseignée'))
            : (data.student.level ? t(data.student.level) : t('Niveau non renseigné'))}</p>
        </section>
        <div className="sp-stats">
          <button type="button" className="sp-stat" onClick={() => setPage('cours')}><strong>{data.courses.length}</strong><div>{t('Cours publiés pour votre niveau')}</div></button>
          <button type="button" className="sp-stat" onClick={() => setPage('documents')}><strong>{data.documents.length}</strong><div>{t('Documents personnels')}</div></button>
          {nationalCount > 0 && <button type="button" className="sp-stat" onClick={() => setPage('resultats')}><strong>{nationalCount}</strong><div>{t('Résultats d’examens disponibles')}</div></button>}
          <button type="button" className="sp-stat" onClick={() => setPage('annonces')}><strong>{data.announcements.length}</strong><div>{t('Annonces récentes')}</div></button>
        </div>
        <section className="sp-card"><h2>{t('Emploi du temps · {day}', { day: t(data.today) })}</h2>
          {data.todaySchedule.map((item) => <article key={item.id} style={{ borderTop: '1px solid #e4e6ea', paddingTop: 12, marginTop: 12 }}>
            <strong>{item.startTime}–{item.endTime} · {item.title}</strong><p>{t(item.kind)}{item.room ? ` · ${t('Salle {room}', { room: item.room })}` : ''}{item.programName ? ` · ${t(item.programName)}` : ''}{item.className ? ` · ${t(item.className)}` : ''}</p>
          </article>)}
          {!data.todaySchedule.length && <p>{t('Aucune séance planifiée aujourd’hui.')}</p>}
          <h2>{t('Annonces récentes')}</h2>
          {data.announcements.slice(0, 3).map((item) => <article key={item.id} style={{ borderTop: '1px solid #e4e6ea', paddingTop: 12, marginTop: 12 }}><span style={{ display: 'inline-block', color: '#193169', background: '#e9edf5', borderRadius: 999, padding: '3px 8px', fontSize: 12 }}>{t(item.category === 'communique' ? 'Communiqué' : 'Annonce')}</span><h3>{item.title}</h3><p>{item.body}</p></article>)}
          {!data.announcements.length && <p>{t('Aucune annonce publiée pour le moment.')}</p>}
          <button type="button" className="btn btn-secondary" onClick={() => setPage('messages')}>{t('Contacter mon établissement')}</button>
        </section>
      </>}
      {section === 'cours' && <section className="sp-card"><h1>{t('Mes cours et ressources')}</h1>
        {!data.courses.length && <p>{t('Aucun cours publié pour votre niveau pour le moment.')}</p>}
        {data.courses.map((course) => <article key={course.id} style={{ borderTop: '1px solid #e4e6ea', padding: '16px 0' }}>
          {course.coverUrl && <img src={course.coverUrl} alt="" loading="lazy" style={{ display: 'block', width: '100%', maxWidth: 360, aspectRatio: '16 / 9', objectFit: 'cover', borderRadius: 12, marginBottom: 12 }} />}
          <h2>{course.title}</h2><p><strong>{t(course.subject)}</strong></p>{course.description && <p>{course.description}</p>}
          <SupportLinks supports={course.supports} heading="Supports du cours" />
          {data.lessons.filter((lesson) => lesson.courseId === course.id).map((lesson) => {
            const liveDate = formatLiveAt(lesson.liveAt, language);
            return <div key={lesson.id} style={{ marginTop: 10 }}>
              <h3>{lesson.title}</h3>
              <p className="tiny muted">{t(LESSON_KIND_LABEL[lesson.kind] ?? lesson.kind)} · {t('{minutes} min', { minutes: lesson.durationMinutes })}</p>
              {lesson.summary && <p>{lesson.summary}</p>}
              {lesson.kind === 'live' && liveDate && <p className="small"><strong>{t('Séance prévue')}:</strong> {liveDate}</p>}
              {lesson.kind === 'live' && lesson.meetingUrl && <p><a href={lesson.meetingUrl} target="_blank" rel="noopener noreferrer">{t('Rejoindre le cours en direct')}</a></p>}
              {lesson.kind === 'live' && lesson.meetingUrl && <p className="tiny muted">{t('Le lien de la séance ouvre un service externe. Vérifiez l’adresse avant de le rejoindre.')}</p>}
              {lesson.resourceUrl && <p><a href={lesson.resourceUrl} target="_blank" rel="noopener noreferrer">{t('Ouvrir la ressource du cours')}</a></p>}
            </div>;
          })}
        </article>)}
      </section>}
      {section === 'tuteur' && data.tutorAvailable && <LearningTutor />}
      {section === 'dictionnaire' && data.dictionaryAvailable && <Dictionary />}
      {section === 'dossier' && <section style={{ marginTop: 16 }}>
        <h1>{t('Mon dossier scolaire')}</h1>
        <p className="muted">{isSchoolChild
          ? t('Consultez et imprimez vos informations scolaires, résultats, présences, paiements et pièces associées.')
          : t('Consultez et imprimez vos informations universitaires, résultats, présences, paiements et pièces associées.')}</p>
        <StudentHistoryReport
          data={history ?? undefined}
          isLoading={!history && !historyError}
          isError={Boolean(historyError)}
          onRetry={() => {
            setHistoryError('');
            get<StudentHistoryResponse>('/student-portal/history').then(setHistory)
              .catch((err: Error) => setHistoryError(err.message));
          }}
        />
      </section>}
      {section === 'resultats' && (nationalResults && nationalCount > 0
        ? <NationalResultsPanel data={nationalResults} offsetMs={nationalOffset} onRefresh={loadNationalResults} />
        : <section className="sp-card"><h1>{t('Mes résultats')}</h1><p>{t('La consultation de vos résultats est fermée ou pas encore ouverte.')}</p></section>)}
      {section === 'documents' && <section className="sp-card"><h1>{t('Mes documents')}</h1>
        {!data.documents.length && <p>{t('Aucun document personnel ajouté par votre établissement.')}</p>}
        <div className="stack gap-10">{data.documents.map((document) => <article key={document.id} className="row gap-10" style={{ justifyContent: 'space-between', borderTop: '1px solid #e4e6ea', paddingTop: 12 }}>
          <div><strong>{document.title}</strong><p className="tiny muted">{document.fileName} · {Math.ceil(document.size / 1024)} {t('Ko')} · {t(document.source === 'admission' ? 'Dossier d’admission' : 'Document personnel')}</p></div>
          <a className="btn btn-secondary" href={document.url ?? `/api/student-portal/documents/${encodeURIComponent(document.id)}`} target="_blank" rel="noreferrer">{t('Consulter / imprimer séparément')}</a>
        </article>)}</div>
      </section>}
      {section === 'boutique' && <section className="sp-card"><ResourceShop embedded /></section>}
      {section === 'messages' && <section className="sp-card"><div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}><h1>{t('Messages de mon établissement')}</h1><button className="btn btn-primary" onClick={() => setCompose(true)}>{t('Nouveau message')}</button></div>
        {messageError && <p role="alert">{t(messageError)}</p>}
        <div className="grid mobile-stack-grid" style={{ gridTemplateColumns: 'minmax(220px, 300px) 1fr', gap: 16, marginTop: 16 }}>
          <div className="stack gap-8">{threads.map((item) => <button key={item.id} type="button" onClick={() => setSelected(item.id)} style={{ ...navButton, textAlign: 'left', background: selected === item.id ? '#eaeef6' : 'white' }}>
            <strong>{item.subject}</strong><div className="tiny muted">{t(item.status === 'ouvert' ? 'En cours' : 'Clôturé')} · {t('{count} message(s)', { count: item.messageCount })}</div><div className="tiny muted">{item.lastMessagePreview ?? ''}</div>
          </button>)}{!threads.length && <p className="muted">{t('Aucune conversation. Vous pouvez écrire à votre établissement.')}</p>}</div>
          <div style={{ minWidth: 0 }}>
            {thread ? <><h2>{thread.thread.subject}</h2><div className="stack gap-10" style={{ maxHeight: 420, overflow: 'auto' }}>
              {thread.messages.map((message, index) => <article key={message.id ?? `${index}-${message.createdAt}`} style={{ ...panel, marginTop: 0, background: message.mine ? '#eaeef6' : 'white' }}><strong>{message.mine ? t('Vous') : message.authorName || t('Établissement')}</strong><p style={{ whiteSpace: 'pre-wrap' }}>{message.body}</p></article>)}
            </div>
            {thread.canReply && <form className="stack gap-8 mt-12" onSubmit={(event) => void sendReply(event)}><label htmlFor="student-reply">{t('Votre réponse')}</label><textarea id="student-reply" className="input" required maxLength={4000} rows={3} value={reply} onChange={(event) => setReply(event.target.value)} /><button className="btn btn-primary" disabled={messageBusy}>{t('Envoyer')}</button></form>}</>
              : <p className="muted">{t('Choisissez une conversation ou démarrez un échange.')}</p>}
          </div>
        </div>
      </section>}
      {section === 'annonces' && <section className="sp-card"><h1>{t('Annonces de mon établissement')}</h1>
        {!data.announcements.length && <p>{t('Aucune annonce publiée pour le moment.')}</p>}
        {data.announcements.map((item) => <article key={item.id} style={{ borderTop: '1px solid #e4e6ea', paddingTop: 12, marginTop: 12 }}><span style={{ display: 'inline-block', color: '#193169', background: '#e9edf5', borderRadius: 999, padding: '3px 8px', fontSize: 12 }}>{t(item.category === 'communique' ? 'Communiqué' : 'Annonce')}</span><h2>{item.title}</h2><p style={{ whiteSpace: 'pre-wrap' }}>{item.body}</p></article>)}
      </section>}
    </>}
    {compose && <div role="dialog" aria-modal="true" aria-labelledby="student-compose-title" style={{ position: 'fixed', inset: 0, zIndex: 1000, background: '#10231f88', display: 'grid', placeItems: 'center', padding: 16 }}>
      <form onSubmit={(event) => void createMessage(event)} style={{ ...panel, maxWidth: 540, width: '100%', margin: 0 }}>
        <h2 id="student-compose-title">{t('Écrire à l’établissement')}</h2><label htmlFor="student-subject">{t('Objet')}</label>
        <input id="student-subject" className="input" minLength={4} maxLength={160} required value={subject} onChange={(event) => setSubject(event.target.value)} />
        <label htmlFor="student-message-body">{t('Message')}</label><textarea id="student-message-body" className="input" minLength={5} maxLength={4000} rows={5} required value={body} onChange={(event) => setBody(event.target.value)} />
        {messageError && <p role="alert">{t(messageError)}</p>}<div className="row gap-8 mt-12"><button type="button" className="btn btn-secondary" onClick={() => setCompose(false)}>{t('Annuler')}</button><button className="btn btn-primary" disabled={messageBusy}>{t('Envoyer')}</button></div>
      </form>
    </div>}
  </main>;
}

export function StudentActivation() {
  const language = useLanguage();
  const t = (value: string, values?: Readonly<Record<string, string | number>>) => translate(language, value, values);
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const [invitation, setInvitation] = useState<{ name: string; email: string; expiresAt: string } | null>(null);
  const [checking, setChecking] = useState(true);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  const [pending, setPending] = useState(false);
  useEffect(() => {
    let live = true;
    if (token.length !== 64) { setChecking(false); return; }
    post<{ invitation: typeof invitation }>('/student-portal/invitation-info', { token })
      .then((result) => { if (live) setInvitation(result.invitation); }).catch(() => undefined)
      .finally(() => { if (live) setChecking(false); });
    return () => { live = false; };
  }, [token]);
  async function submit(e: React.FormEvent) {
    e.preventDefault(); setError('');
    if (password !== confirm) { setError(t('Les mots de passe ne correspondent pas.')); return; }
    setPending(true);
    try { await post('/student-portal/activation', { token, password }); setDone(true); }
    catch (err) { setError(t(err instanceof Error ? err.message : 'Activation impossible.')); }
    finally { setPending(false); }
  }
  return <main className="student-portal" style={{ ...shell, maxWidth: 540 }} dir={language === 'ar' ? 'rtl' : 'ltr'}><section className="sp-card">
    <p>{t('School Net Academy · espace universitaire')}</p><h1>{t('Activer mon espace étudiant')}</h1>
    {checking ? <p>{t('Vérification du lien…')}</p> : done ? <p>{t('Votre compte est prêt.')} <Link to="/connexion">{t('Se connecter')}</Link></p> : !invitation ? <p>{t('Lien invalide ou expiré. Contactez votre établissement.')}</p> : <>
      <p>{t('Bonjour {name}. Créez votre mot de passe pour {email}.', { name: invitation.name, email: invitation.email })}</p>
      <form onSubmit={submit} className="stack gap-12">
        <label>{t('Mot de passe')}<input className="input" type="password" autoComplete="new-password" minLength={8} maxLength={120} required value={password} onChange={(e) => setPassword(e.target.value)} /></label>
        <label>{t('Confirmer')}<input className="input" type="password" autoComplete="new-password" minLength={8} maxLength={120} required value={confirm} onChange={(e) => setConfirm(e.target.value)} /></label>
        {error && <p role="alert">{error}</p>}<button className="btn btn-primary" disabled={pending}>{t('Activer mon compte')}</button>
      </form>
    </>}
  </section></main>;
}
