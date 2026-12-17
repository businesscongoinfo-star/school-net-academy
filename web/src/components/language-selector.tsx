import { PUBLIC_LANGUAGES, type PublicLanguage } from '../lib/public-languages';
import { setLanguage, useLanguage } from '../lib/language';
import { StaticText } from './static-text';


export function LanguageSelector({ className = '' }: { className?: string }) {
  const language = useLanguage();
  return <label className={`language-selector ${className}`}><span className="sr-only">{<StaticText source={"Langue / Language"} />}</span><select aria-label="Langue / Language" data-sna-i18n-aria-label={"Langue / Language"} value={language} onChange={(event) => setLanguage(event.target.value as PublicLanguage)}>
    {PUBLIC_LANGUAGES.map((item) => <option value={item.id} key={item.id}>{item.label}</option>)}
  </select></label>;
}
