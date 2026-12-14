import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Bot, Send } from 'lucide-react';
import { get, post } from '../lib/api';
import { useLanguage } from '../lib/language';
import { Button, Card } from './ui';

const texts = {
  fr: { title: 'Question à l’assistant pédagogique', description: 'Posez une question sur une notion ou demandez des indices pour un exercice. Les réponses peuvent contenir des erreurs : vérifiez-les avec votre enseignant.', privacy: 'Votre question est transmise à OpenAI lorsque vous l’envoyez. Ne saisissez ni nom, coordonnées, établissement, notes, ni autre donnée personnelle. Aucun dossier élève n’est transmis automatiquement.', consent: 'J’ai compris et j’accepte cet envoi à OpenAI.', label: 'Votre question', placeholder: 'Exemple : comment résoudre une équation du premier degré ?', send: 'Envoyer la question', waiting: 'Réponse en cours…', unavailable: 'L’assistant est indisponible ou n’a pas encore été configuré.', retry: 'La réponse est indisponible. Réessayez plus tard.', answer: 'Réponse de l’assistant', paid: 'L’IA pédagogique est réservée aux établissements disposant d’un abonnement actif. Contactez votre direction.', configured: 'La configuration est présente ; la disponibilité réelle dépend d’OpenAI.', clear: 'Effacer la réponse' },
  en: { title: 'Ask the learning assistant', description: 'Ask about a concept or request hints for an exercise. Answers may be wrong: check them with your teacher.', privacy: 'Your question is sent to OpenAI when you submit it. Do not enter names, contact details, school, grades or other personal data. No student records are sent automatically.', consent: 'I understand and agree to sending this to OpenAI.', label: 'Your question', placeholder: 'Example: how do I solve a linear equation?', send: 'Send question', waiting: 'Preparing an answer…', unavailable: 'The assistant is unavailable or has not been configured.', retry: 'The answer is unavailable. Please try again later.', answer: 'Assistant’s answer', paid: 'The learning assistant requires an active school subscription. Contact your school.', configured: 'Configuration is present; actual availability depends on OpenAI.', clear: 'Clear answer' },
  sw: { title: 'Uliza msaidizi wa masomo', description: 'Uliza kuhusu dhana au omba vidokezo vya zoezi. Majibu yanaweza kukosea: hakiki na mwalimu wako.', privacy: 'Swali lako hutumwa kwa OpenAI unapolituma. Usiandike majina, mawasiliano, shule, alama au taarifa nyingine binafsi. Hakuna jalada la mwanafunzi linalotumwa moja kwa moja.', consent: 'Nimeelewa na ninakubali kutuma kwa OpenAI.', label: 'Swali lako', placeholder: 'Mfano: ninawezaje kutatua mlinganyo?', send: 'Tuma swali', waiting: 'Jibu linaandaliwa…', unavailable: 'Msaidizi hapatikani au hajasanidiwa.', retry: 'Jibu halipatikani. Jaribu tena baadaye.', answer: 'Jibu la msaidizi', paid: 'Msaidizi wa masomo unahitaji usajili wa shule unaotumika. Wasiliana na shule.', configured: 'Usanidi upo; upatikanaji unategemea OpenAI.', clear: 'Futa jibu' },
  ar: { title: 'اسأل المساعد التعليمي', description: 'اسأل عن مفهوم أو اطلب تلميحات لتمرين. قد تتضمن الإجابات أخطاء، فتحقق منها مع معلمك.', privacy: 'يُرسل سؤالك إلى OpenAI عند الإرسال. لا تكتب الأسماء أو معلومات الاتصال أو المدرسة أو الدرجات أو أي بيانات شخصية. لا تُرسل ملفات الطلاب تلقائياً.', consent: 'فهمت وأوافق على الإرسال إلى OpenAI.', label: 'سؤالك', placeholder: 'مثال: كيف أحل معادلة خطية؟', send: 'إرسال السؤال', waiting: 'جارٍ إعداد الإجابة…', unavailable: 'المساعد غير متاح أو لم تتم تهيئته بعد.', retry: 'الإجابة غير متاحة. حاول لاحقاً.', answer: 'إجابة المساعد', paid: 'يتطلب المساعد التعليمي اشتراكاً مدرسياً فعالاً. تواصل مع الإدارة.', configured: 'الإعداد موجود؛ يعتمد التوفر الفعلي على OpenAI.', clear: 'مسح الإجابة' },
  pt: { title: 'Pergunte ao assistente de aprendizagem', description: 'Pergunte sobre um conceito ou peça pistas para um exercício. As respostas podem conter erros: confirme-as com o professor.', privacy: 'A sua pergunta é enviada à OpenAI quando a submete. Não indique nomes, contactos, escola, notas ou outros dados pessoais. Nenhum processo de aluno é enviado automaticamente.', consent: 'Compreendo e aceito este envio à OpenAI.', label: 'A sua pergunta', placeholder: 'Exemplo: como resolver uma equação do primeiro grau?', send: 'Enviar pergunta', waiting: 'A preparar a resposta…', unavailable: 'O assistente está indisponível ou ainda não foi configurado.', retry: 'A resposta está indisponível. Tente mais tarde.', answer: 'Resposta do assistente', paid: 'O assistente exige uma subscrição ativa da instituição. Contacte a direção.', configured: 'A configuração está presente; a disponibilidade real depende da OpenAI.', clear: 'Apagar resposta' },
} as const;

export function LearningTutor() {
  const language = useLanguage();
  const t = texts[language];
  const status = useQuery({ queryKey: ['learning', 'tutor-status'], queryFn: () => get<{ configured: boolean; entitled: boolean }>('/learning/tutor/status'), retry: false });
  const [question, setQuestion] = useState('');
  const [consent, setConsent] = useState(false);
  const [reply, setReply] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!consent || pending || question.trim().length < 2) return;
    setPending(true); setError(false); setReply('');
    try {
      const result = await post<{ reply: string }>('/learning/tutor/question', { question: question.trim(), language, consent: true });
      setReply(result.reply);
    } catch { setError(true); } finally { setPending(false); }
  }
  return <Card className="card-pad learning-tutor">
    <h2><Bot size={20} aria-hidden="true" /> {t.title}</h2>
    <p>{t.description}</p><p className="learning-tutor-privacy">{t.privacy}</p>
    {status.isLoading ? <p role="status">…</p> : status.isError || !status.data?.configured ? <p role="status">{t.unavailable}</p> : !status.data.entitled ? <p role="status">{t.paid}</p> : <>
      <p className="small muted">{t.configured}</p>
      <form onSubmit={submit} className="learning-tutor-form">
        <label htmlFor="tutor-question">{t.label}</label>
        <textarea id="tutor-question" className="input" rows={4} maxLength={1800} value={question} onChange={(event) => setQuestion(event.target.value)} placeholder={t.placeholder} />
        <label className="learning-tutor-consent"><input type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)} /> <span>{t.consent}</span></label>
        <Button variant="primary" type="submit" icon={Send} disabled={!consent || pending || question.trim().length < 2}>{pending ? t.waiting : t.send}</Button>
      </form>
      {error && <p role="alert">{t.retry}</p>}
      {reply && <div className="learning-tutor-answer" role="status"><strong>{t.answer}</strong><p>{reply}</p><Button variant="ghost" onClick={() => setReply('')}>{t.clear}</Button></div>}
    </>}
  </Card>;
}
