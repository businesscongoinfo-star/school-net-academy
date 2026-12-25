import { useState } from 'react';
import type { FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import { ApiError, get } from '../lib/api';
import { useLanguage } from '../lib/language';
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

export function Dictionary() {
  const language = useLanguage();
  const t = copy[language as keyof typeof copy] ?? copy.fr;
  const status = useQuery({ queryKey: ['dictionary', 'status'], queryFn: () => get<{ enabled: boolean }>('/dictionary/status'), retry: false });
  const [word, setWord] = useState('');
  const [from, setFrom] = useState<Lang>('fr');
  const [to, setTo] = useState<Lang>('en');
  const [entry, setEntry] = useState<Entry | null>(null);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);

  async function search(event: FormEvent) {
    event.preventDefault();
    const clean = word.trim();
    if (!clean) return;
    setPending(true); setError(''); setEntry(null);
    try {
      const params = new URLSearchParams({ word: clean, from, to });
      const result = await get<{ entry: Entry }>(`/dictionary/lookup?${params.toString()}`);
      setEntry(result.entry);
    } catch (err) {
      setError(err instanceof ApiError && err.status === 404 ? t.notFound : err instanceof ApiError && err.status === 400 ? err.message : t.retry);
    } finally { setPending(false); }
  }

  if (status.data && !status.data.enabled) return <Card className="dictionary-shell"><p className="dictionary-closed" role="status">{t.closed}</p></Card>;

  return (
    <Card className="dictionary-shell">
     <div dir={language === 'ar' ? 'rtl' : 'ltr'}>
      <h2>{t.title}</h2>
      <p className="dictionary-intro">{t.intro}</p>
      <form className="dictionary-form" onSubmit={search}>
        <label>{t.word}<input value={word} maxLength={40} onChange={(event) => setWord(event.target.value)} autoComplete="off" /></label>
        <label>{t.from}<select value={from} onChange={(event) => setFrom(event.target.value as Lang)}>{LANGS.map((code) => <option key={code} value={code}>{LANG_NAMES[code]}</option>)}</select></label>
        <label>{t.to}<select value={to} onChange={(event) => setTo(event.target.value as Lang)}>{LANGS.map((code) => <option key={code} value={code}>{LANG_NAMES[code]}</option>)}</select></label>
        <Button variant="primary" icon={Search} type="submit" disabled={pending || !word.trim()}>{pending ? t.searching : t.search}</Button>
      </form>
      {error && <p className="dictionary-error" role="alert">{error}</p>}
      {entry && (
        <article className="dictionary-entry" aria-live="polite">
          <header><strong>{entry.word}</strong> {entry.partOfSpeech && <em>{entry.partOfSpeech}</em>} {entry.pronunciation && <span>{entry.pronunciation}</span>}</header>
          <ol>{entry.meanings.map((meaning, index) => (
            <li key={index}><p>{meaning.definition}</p>{meaning.example && <p className="dictionary-example"><span>{t.example} : </span>{meaning.example}</p>}</li>
          ))}</ol>
          {entry.translation && <p><strong>{t.translation} : </strong>{entry.translation}</p>}
          {entry.synonyms.length > 0 && <p><strong>{t.synonyms} : </strong>{entry.synonyms.join(', ')}</p>}
        </article>
      )}
     </div>
    </Card>
  );
}
