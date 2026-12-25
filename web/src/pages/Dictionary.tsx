import { Dictionary } from '../components/dictionary';
import { PageHeader } from '../components/ui';
import { translate, useLanguage } from '../lib/language';

export function DictionaryPage() {
  const language = useLanguage();
  return <div className="learning-page" dir={language === 'ar' ? 'rtl' : 'ltr'}>
    <PageHeader title={translate(language, 'Dictionnaire')} />
    <Dictionary />
  </div>;
}
