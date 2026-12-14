import { LearningTutor } from '../components/learning-tutor';
import { PageHeader } from '../components/ui';
import { translate, useLanguage } from '../lib/language';

export function TutorPage() {
  const language = useLanguage();
  return <div className="learning-page" dir={language === 'ar' ? 'rtl' : 'ltr'}>
    <PageHeader title={translate(language, 'Assistant pédagogique')} />
    <LearningTutor />
  </div>;
}
