import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Mic, Search, Square, Volume2, VolumeX } from 'lucide-react';
import { ApiError, get } from '../lib/api';
import { useLanguage } from '../lib/language';
import { translateWord } from '../lib/word-glossary';
import { Button, Card } from './ui';

const LANGS = ['fr', 'en', 'sw', 'ar', 'pt'] as const;
type Lang = typeof LANGS[number];
const LANG_NAMES: Record<Lang, string> = { fr: 'Français', en: 'English', sw: 'Kiswahili', ar: 'العربية', pt: 'Português' };

type Entry = {
  word: string; partOfSpeech: string; pronunciation: string;
  meanings: { definition: string; example: string }[];
  translation: string; synonyms: string[];
};

const copy = {
  fr: { title: 'Dictionnaire', intro: 'Tapez un mot pour voir sa définition, un exemple et sa traduction.', word: 'Mot', from: 'Langue du mot', to: 'Traduire en', search: 'Chercher', searching: 'Recherche…', example: 'Exemple', translation: 'Traduction', synonyms: 'Synonymes', closed: 'Le dictionnaire n’est pas activé pour votre établissement. Adressez-vous à l’administration de l’école.', notFound: 'Ce mot n’a pas été trouvé.', retry: 'Le dictionnaire est temporairement indisponible. Réessayez plus tard.' },
  en: { title: 'Dictionary', intro: 'Type a word to see its definition, an example and its translation.', word: 'Word', from: 'Language of the word', to: 'Translate into', search: 'Search', searching: 'Searching…', example: 'Example', translation: 'Translation', synonyms: 'Synonyms', closed: 'The dictionary is not enabled for your school. Please contact the school administration.', notFound: 'This word was not found.', retry: 'The dictionary is temporarily unavailable. Try again later.' },
  sw: { title: 'Kamusi', intro: 'Andika neno ili uone maana yake, mfano na tafsiri.', word: 'Neno', from: 'Lugha ya neno', to: 'Tafsiri kwa', search: 'Tafuta', searching: 'Inatafuta…', example: 'Mfano', translation: 'Tafsiri', synonyms: 'Visawe', closed: 'Kamusi haijawashwa kwa shule yako. Wasiliana na uongozi wa shule.', notFound: 'Neno hili halikupatikana.', retry: 'Kamusi haipatikani kwa sasa. Jaribu tena baadaye.' },
  ar: { title: 'القاموس', intro: 'اكتب كلمة لعرض معناها ومثال عليها وترجمتها.', word: 'الكلمة', from: 'لغة الكلمة', to: 'ترجمة إلى', search: 'بحث', searching: 'جارٍ البحث…', example: 'مثال', translation: 'الترجمة', synonyms: 'مرادفات', closed: 'القاموس غير مفعّل لمؤسستك. يرجى التواصل مع إدارة المدرسة.', notFound: 'لم يتم العثور على هذه الكلمة.', retry: 'القاموس غير متاح مؤقتاً. حاول لاحقاً.' },
  pt: { title: 'Dicionário', intro: 'Escreva uma palavra para ver a definição, um exemplo e a tradução.', word: 'Palavra', from: 'Idioma da palavra', to: 'Traduzir para', search: 'Pesquisar', searching: 'A pesquisar…', example: 'Exemplo', translation: 'Tradução', synonyms: 'Sinónimos', closed: 'O dicionário não está ativo para a sua escola. Contacte a administração da escola.', notFound: 'Esta palavra não foi encontrada.', retry: 'O dicionário está temporariamente indisponível. Tente mais tarde.' },
} as const;

const extraCopy: Record<string, {
  listen: string; stop: string; dictate: string; listening: string; dictationUnavailable: string; speechUnavailable: string;
  noTranslation: string; glossary: string; definitions: string;
}> = {
  fr: {
    listen: 'Écouter', stop: 'Arrêter', dictate: 'Dicter le mot', listening: 'Je vous écoute…',
    dictationUnavailable: 'La dictée n’est pas disponible dans ce navigateur.', speechUnavailable: 'La lecture vocale n’est pas disponible dans ce navigateur.',
    noTranslation: 'Pas encore de traduction pour ce mot dans le vocabulaire de la plateforme.', glossary: 'Vocabulaire déjà présent dans la plateforme.', definitions: 'Définitions',
  },
  en: {
    listen: 'Listen', stop: 'Stop', dictate: 'Dictate the word', listening: 'Listening…',
    dictationUnavailable: 'Dictation is not available in this browser.', speechUnavailable: 'Read-aloud is not available in this browser.',
    noTranslation: 'No translation for this word in the platform vocabulary yet.', glossary: 'From the vocabulary already in the platform.', definitions: 'Definitions',
  },
  sw: {
    listen: 'Sikiliza', stop: 'Simamisha', dictate: 'Tamka neno', listening: 'Ninasikiliza…',
    dictationUnavailable: 'Kutamka hakupatikani kwenye kivinjari hiki.', speechUnavailable: 'Usomaji wa sauti haupatikani kwenye kivinjari hiki.',
    noTranslation: 'Bado hakuna tafsiri ya neno hili kwenye msamiati wa jukwaa.', glossary: 'Kutoka msamiati uliopo kwenye jukwaa.', definitions: 'Ufafanuzi',
  },
  ar: {
    listen: 'استمع', stop: 'إيقاف', dictate: 'أملِ الكلمة', listening: 'أنا أستمع…',
    dictationUnavailable: 'الإملاء الصوتي غير متاح في هذا المتصفح.', speechUnavailable: 'القراءة الصوتية غير متاحة في هذا المتصفح.',
    noTranslation: 'لا توجد ترجمة لهذه الكلمة في مفردات المنصة بعد.', glossary: 'من المفردات الموجودة في المنصة.', definitions: 'التعريفات',
  },
  pt: {
    listen: 'Ouvir', stop: 'Parar', dictate: 'Ditar a palavra', listening: 'A ouvir…',
    dictationUnavailable: 'O ditado não está disponível neste navegador.', speechUnavailable: 'A leitura em voz alta não está disponível neste navegador.',
    noTranslation: 'Ainda não há tradução deste termo no vocabulário da plataforma.', glossary: 'Vocabulário já presente na plataforma.', definitions: 'Definições',
  },
};

const SPEECH_LANG: Record<Lang, string> = { fr: 'fr-FR', en: 'en-US', sw: 'sw-KE', ar: 'ar', pt: 'pt-PT' };

type SpeechRecognitionLike = {
  lang: string; interimResults: boolean; maxAlternatives: number;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: (() => void) | null; onend: (() => void) | null;
  start: () => void; stop: () => void; abort: () => void;
};
type SpeechWindow = Window & {
  SpeechRecognition?: new () => SpeechRecognitionLike;
  webkitSpeechRecognition?: new () => SpeechRecognitionLike;
};

export function Dictionary() {
  const language = useLanguage();
  const t = copy[language as keyof typeof copy] ?? copy.fr;
  const extra = extraCopy[language] ?? extraCopy.fr;
  const status = useQuery({ queryKey: ['dictionary', 'status'], queryFn: () => get<{ enabled: boolean }>('/dictionary/status'), retry: false });
  const [word, setWord] = useState('');
  const [searched, setSearched] = useState('');
  const [from, setFrom] = useState<Lang>(() => (LANGS as readonly string[]).includes(language) ? language as Lang : 'fr');
  const [to, setTo] = useState<Lang>('en');
  const [entry, setEntry] = useState<Entry | null>(null);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [speakingKey, setSpeakingKey] = useState<string | null>(null);
  const [listening, setListening] = useState(false);
  const [notice, setNotice] = useState('');
  const recognition = useRef<SpeechRecognitionLike | null>(null);
  const speechSupported = typeof window !== 'undefined' && 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined';
  const SpeechCtor = typeof window !== 'undefined'
    ? (window as SpeechWindow).SpeechRecognition ?? (window as SpeechWindow).webkitSpeechRecognition
    : undefined;

  useEffect(() => () => {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) window.speechSynthesis.cancel();
    try { recognition.current?.abort(); } catch { /* déjà arrêté */ }
  }, []);

  function stopSpeaking() {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) window.speechSynthesis.cancel();
    setSpeakingKey(null);
  }

  function speak(text: string, lang: Lang | 'ui', key: string) {
    if (!speechSupported) { setNotice(extra.speechUnavailable); return; }
    if (speakingKey === key) { stopSpeaking(); return; }
    const clean = text.replace(/\s+/g, ' ').trim();
    if (!clean) return;
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(clean);
    utterance.lang = SPEECH_LANG[lang === 'ui' ? (language as Lang) : lang] ?? 'fr-FR';
    utterance.rate = 0.9;
    utterance.onend = () => setSpeakingKey(null);
    utterance.onerror = () => setSpeakingKey(null);
    setNotice('');
    setSpeakingKey(key);
    window.speechSynthesis.speak(utterance);
  }

  function dictate() {
    if (!SpeechCtor) { setNotice(extra.dictationUnavailable); return; }
    if (listening) { try { recognition.current?.stop(); } catch { setListening(false); } return; }
    const current = new SpeechCtor();
    current.lang = SPEECH_LANG[from];
    current.interimResults = false;
    current.maxAlternatives = 1;
    current.onresult = (event) => {
      const heard = event.results[0]?.[0]?.transcript ?? '';
      const first = heard.trim().split(/\s+/)[0]?.replace(/[.,;:!?«»"]+$/g, '') ?? '';
      if (first) setWord(first);
    };
    current.onerror = () => setListening(false);
    current.onend = () => setListening(false);
    recognition.current = current;
    setNotice('');
    setListening(true);
    try { current.start(); } catch { setListening(false); setNotice(extra.dictationUnavailable); }
  }

  async function search(event: FormEvent) {
    event.preventDefault();
    const clean = word.trim();
    if (!clean) return;
    stopSpeaking();
    setPending(true); setError(''); setEntry(null); setSearched(clean);
    try {
      const params = new URLSearchParams({ word: clean, from, to });
      const result = await get<{ entry: Entry }>(`/dictionary/lookup?${params.toString()}`);
      setEntry(result.entry);
    } catch (err) {
      setError(err instanceof ApiError && err.status === 404 ? t.notFound : err instanceof ApiError && err.status === 400 ? err.message : t.retry);
    } finally { setPending(false); }
  }

  if (status.data && !status.data.enabled) return <Card className="dictionary-shell"><p className="dictionary-closed" role="status">{t.closed}</p></Card>;

  const translated = entry && from !== to ? translateWord(searched || entry.word, from, to) : null;

  return (
    <Card className="dictionary-shell">
     <div dir={language === 'ar' ? 'rtl' : 'ltr'}>
      <h2>{t.title}</h2>
      <p className="dictionary-intro">{t.intro}</p>
      <form className="dictionary-form" onSubmit={search}>
        <label className="dictionary-word-field">{t.word}
          <span className="dictionary-word-input">
            <input value={word} maxLength={40} onChange={(event) => setWord(event.target.value)} autoComplete="off" />
            <button className={`dictionary-icon-button${listening ? ' is-active' : ''}`} type="button"
              title={SpeechCtor ? extra.dictate : extra.dictationUnavailable} aria-label={SpeechCtor ? extra.dictate : extra.dictationUnavailable}
              aria-pressed={listening} onClick={dictate} disabled={!SpeechCtor}>
              {listening ? <Square size={16} aria-hidden="true" /> : <Mic size={16} aria-hidden="true" />}
            </button>
          </span>
        </label>
        <label>{t.from}<select value={from} onChange={(event) => setFrom(event.target.value as Lang)}>{LANGS.map((code) => <option key={code} value={code}>{LANG_NAMES[code]}</option>)}</select></label>
        <label>{t.to}<select value={to} onChange={(event) => setTo(event.target.value as Lang)}>{LANGS.map((code) => <option key={code} value={code}>{LANG_NAMES[code]}</option>)}</select></label>
        <Button variant="primary" icon={Search} type="submit" disabled={pending || !word.trim()}>{pending ? t.searching : t.search}</Button>
      </form>
      {listening && <p className="dictionary-notice" role="status">{extra.listening}</p>}
      {notice && <p className="dictionary-notice" role="status">{notice}</p>}
      {error && <p className="dictionary-error" role="alert">{error}</p>}
      {entry && (
        <article className="dictionary-entry" aria-live="polite">
          <header>
            <strong>{entry.word}</strong> {entry.partOfSpeech && <em>{entry.partOfSpeech}</em>} {entry.pronunciation && <span>{entry.pronunciation}</span>}
            <button className={`dictionary-icon-button${speakingKey === 'word' ? ' is-active' : ''}`} type="button"
              aria-label={speakingKey === 'word' ? extra.stop : extra.listen} aria-pressed={speakingKey === 'word'}
              onClick={() => speak(entry.word, from, 'word')}>
              {speakingKey === 'word' ? <VolumeX size={16} aria-hidden="true" /> : <Volume2 size={16} aria-hidden="true" />}
            </button>
          </header>
          <h3 className="dictionary-section-title">{extra.definitions}</h3>
          <ol>{entry.meanings.map((meaning, index) => (
            <li key={index}>
              <p>{meaning.definition}
                <button className={`dictionary-icon-button${speakingKey === `def-${index}` ? ' is-active' : ''}`} type="button"
                  aria-label={speakingKey === `def-${index}` ? extra.stop : extra.listen} aria-pressed={speakingKey === `def-${index}`}
                  onClick={() => speak(meaning.definition, 'ui', `def-${index}`)}>
                  {speakingKey === `def-${index}` ? <VolumeX size={14} aria-hidden="true" /> : <Volume2 size={14} aria-hidden="true" />}
                </button>
              </p>
              {meaning.example && <p className="dictionary-example"><span>{t.example} : </span>{meaning.example}
                <button className={`dictionary-icon-button${speakingKey === `ex-${index}` ? ' is-active' : ''}`} type="button"
                  aria-label={speakingKey === `ex-${index}` ? extra.stop : extra.listen} aria-pressed={speakingKey === `ex-${index}`}
                  onClick={() => speak(meaning.example, from, `ex-${index}`)}>
                  {speakingKey === `ex-${index}` ? <VolumeX size={14} aria-hidden="true" /> : <Volume2 size={14} aria-hidden="true" />}
                </button>
              </p>}
            </li>
          ))}</ol>
          {from !== to && (translated
            ? <p className="dictionary-translation"><strong>{t.translation} : </strong>{translated} <small>{extra.glossary}</small></p>
            : <p className="dictionary-note">{extra.noTranslation}</p>)}
          {entry.synonyms.length > 0 && <p><strong>{t.synonyms} : </strong>{entry.synonyms.join(', ')}</p>}
        </article>
      )}
     </div>
    </Card>
  );
}
