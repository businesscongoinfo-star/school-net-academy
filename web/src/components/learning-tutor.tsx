import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Bot, Send, Mic, Square, ImagePlus } from 'lucide-react';
import { get, post } from '../lib/api';
import { useLanguage } from '../lib/language';
import { Button, Card } from './ui';

const texts = {
  fr: { title: 'Question à l’assistant pédagogique', description: 'Posez une question sur une notion ou demandez un indice à la fois. Le tuteur vous guide étape par étape sans faire l’exercice à votre place. Les réponses peuvent contenir des erreurs : vérifiez-les avec votre enseignant.', privacy: 'Votre question est transmise à OpenAI lorsque vous l’envoyez. Ne saisissez ni nom, coordonnées, établissement, notes, ni autre donnée personnelle. Aucun dossier élève n’est transmis automatiquement.', consent: 'J’ai compris et j’accepte cet envoi à OpenAI.', label: 'Votre question', placeholder: 'Exemple : comment résoudre une équation du premier degré ?', send: 'Envoyer la question', waiting: 'Réponse en cours…', unavailable: 'L’assistant est indisponible ou n’a pas encore été configuré.', retry: 'La réponse est indisponible. Réessayez plus tard.', answer: 'Réponse de l’assistant', paid: 'L’IA pédagogique est réservée aux établissements disposant d’un abonnement actif. Contactez votre direction.', configured: 'La configuration est présente ; la disponibilité réelle dépend d’OpenAI.', clear: 'Effacer la réponse' },
  en: { title: 'Ask the learning assistant', description: 'Ask about a concept or request one hint at a time. The tutor guides you step by step instead of doing the exercise for you. Answers may be wrong: check them with your teacher.', privacy: 'Your question is sent to OpenAI when you submit it. Do not enter names, contact details, school, grades or other personal data. No student records are sent automatically.', consent: 'I understand and agree to sending this to OpenAI.', label: 'Your question', placeholder: 'Example: how do I solve a linear equation?', send: 'Send question', waiting: 'Preparing an answer…', unavailable: 'The assistant is unavailable or has not been configured.', retry: 'The answer is unavailable. Please try again later.', answer: 'Assistant’s answer', paid: 'The learning assistant requires an active school subscription. Contact your school.', configured: 'Configuration is present; actual availability depends on OpenAI.', clear: 'Clear answer' },
  sw: { title: 'Uliza msaidizi wa masomo', description: 'Uliza kuhusu dhana au omba kidokezo kimoja kwa wakati. Mwalimu anakuelekeza hatua kwa hatua badala ya kukufanyia zoezi. Majibu yanaweza kukosea: hakiki na mwalimu wako.', privacy: 'Swali lako hutumwa kwa OpenAI unapolituma. Usiandike majina, mawasiliano, shule, alama au taarifa nyingine binafsi. Hakuna jalada la mwanafunzi linalotumwa moja kwa moja.', consent: 'Nimeelewa na ninakubali kutuma kwa OpenAI.', label: 'Swali lako', placeholder: 'Mfano: ninawezaje kutatua mlinganyo?', send: 'Tuma swali', waiting: 'Jibu linaandaliwa…', unavailable: 'Msaidizi hapatikani au hajasanidiwa.', retry: 'Jibu halipatikani. Jaribu tena baadaye.', answer: 'Jibu la msaidizi', paid: 'Msaidizi wa masomo unahitaji usajili wa shule unaotumika. Wasiliana na shule.', configured: 'Usanidi upo; upatikanaji unategemea OpenAI.', clear: 'Futa jibu' },
  ar: { title: 'اسأل المساعد التعليمي', description: 'اسأل عن مفهوم أو اطلب تلميحاً واحداً في كل مرة. يوجّهك المعلّم خطوة بخطوة بدلاً من حل التمرين نيابةً عنك. قد تتضمن الإجابات أخطاء، فتحقق منها مع معلمك.', privacy: 'يُرسل سؤالك إلى OpenAI عند الإرسال. لا تكتب الأسماء أو معلومات الاتصال أو المدرسة أو الدرجات أو أي بيانات شخصية. لا تُرسل ملفات الطلاب تلقائياً.', consent: 'فهمت وأوافق على الإرسال إلى OpenAI.', label: 'سؤالك', placeholder: 'مثال: كيف أحل معادلة خطية؟', send: 'إرسال السؤال', waiting: 'جارٍ إعداد الإجابة…', unavailable: 'المساعد غير متاح أو لم تتم تهيئته بعد.', retry: 'الإجابة غير متاحة. حاول لاحقاً.', answer: 'إجابة المساعد', paid: 'يتطلب المساعد التعليمي اشتراكاً مدرسياً فعالاً. تواصل مع الإدارة.', configured: 'الإعداد موجود؛ يعتمد التوفر الفعلي على OpenAI.', clear: 'مسح الإجابة' },
  pt: { title: 'Pergunte ao assistente de aprendizagem', description: 'Pergunte sobre um conceito ou peça uma pista de cada vez. O tutor orienta-o passo a passo, sem fazer o exercício por si. As respostas podem conter erros: confirme-as com o professor.', privacy: 'A sua pergunta é enviada à OpenAI quando a submete. Não indique nomes, contactos, escola, notas ou outros dados pessoais. Nenhum processo de aluno é enviado automaticamente.', consent: 'Compreendo e aceito este envio à OpenAI.', label: 'A sua pergunta', placeholder: 'Exemplo: como resolver uma equação do primeiro grau?', send: 'Enviar pergunta', waiting: 'A preparar a resposta…', unavailable: 'O assistente está indisponível ou ainda não foi configurado.', retry: 'A resposta está indisponível. Tente mais tarde.', answer: 'Resposta do assistente', paid: 'O assistente exige uma subscrição ativa da instituição. Contacte a direção.', configured: 'A configuração está presente; a disponibilidade real depende da OpenAI.', clear: 'Apagar resposta' },
} as const;

const mediaText = {
  fr: { warning: 'Photo ou voix : le fichier est transmis à OpenAI pour analyse ou transcription. Ne partagez pas de visages, noms, coordonnées, notes ou documents confidentiels. Une photo ou un vocal par envoi.', photo: 'Ajouter une photo', record: 'Enregistrer un vocal', stop: 'Arrêter l’enregistrement', recording: 'Enregistrement en cours (60 secondes maximum)', readyPhoto: 'Photo prête', readyAudio: 'Vocal prêt', remove: 'Retirer la pièce jointe', error: 'Impossible de lire ce fichier ou d’utiliser le microphone. Vérifiez les autorisations et réessayez.', auto: 'Aidez-moi à comprendre ce document ou cette question.', size: 'La pièce jointe est trop volumineuse.' },
  en: { warning: 'Photo or voice: the file is sent to OpenAI for analysis or transcription. Do not share faces, names, contact details, grades or confidential documents. One photo or voice note per request.', photo: 'Add a photo', record: 'Record a voice note', stop: 'Stop recording', recording: 'Recording (60 seconds maximum)', readyPhoto: 'Photo ready', readyAudio: 'Voice note ready', remove: 'Remove attachment', error: 'Could not read the file or use the microphone. Check permissions and try again.', auto: 'Help me understand this document or question.', size: 'The attachment is too large.' },
  sw: { warning: 'Picha au sauti: faili hutumwa kwa OpenAI kuchambuliwa au kunakiliwa. Usishiriki nyuso, majina, mawasiliano, alama au nyaraka za siri. Picha au sauti moja kwa ombi.', photo: 'Ongeza picha', record: 'Rekodi sauti', stop: 'Simamisha kurekodi', recording: 'Inarekodi (hadi sekunde 60)', readyPhoto: 'Picha iko tayari', readyAudio: 'Sauti iko tayari', remove: 'Ondoa kiambatisho', error: 'Imeshindikana kusoma faili au kutumia kipaza sauti. Angalia ruhusa na ujaribu tena.', auto: 'Nisaidie kuelewa hati hii au swali hili.', size: 'Kiambatisho ni kikubwa mno.' },
  ar: { warning: 'الصورة أو التسجيل يُرسل إلى OpenAI للتحليل أو التفريغ. لا تشارك الوجوه أو الأسماء أو بيانات الاتصال أو الدرجات أو المستندات السرية. صورة أو تسجيل واحد لكل طلب.', photo: 'إضافة صورة', record: 'تسجيل رسالة صوتية', stop: 'إيقاف التسجيل', recording: 'جارٍ التسجيل (بحد أقصى 60 ثانية)', readyPhoto: 'الصورة جاهزة', readyAudio: 'التسجيل جاهز', remove: 'إزالة المرفق', error: 'تعذرت قراءة الملف أو استخدام الميكروفون. تحقق من الأذونات وحاول مجدداً.', auto: 'ساعدني في فهم هذا المستند أو السؤال.', size: 'المرفق كبير جداً.' },
  pt: { warning: 'A foto ou gravação é enviada à OpenAI para análise ou transcrição. Não partilhe rostos, nomes, contactos, notas ou documentos confidenciais. Uma foto ou gravação por pedido.', photo: 'Adicionar foto', record: 'Gravar mensagem de voz', stop: 'Parar gravação', recording: 'A gravar (máximo de 60 segundos)', readyPhoto: 'Foto pronta', readyAudio: 'Gravação pronta', remove: 'Remover anexo', error: 'Não foi possível ler o ficheiro ou usar o microfone. Verifique as permissões e tente novamente.', auto: 'Ajude-me a compreender este documento ou pergunta.', size: 'O anexo é demasiado grande.' },
} as const;

type Attachment = { kind: 'image' | 'audio'; data: string };
function dataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => { const reader = new FileReader(); reader.onerror = () => reject(new Error('read')); reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('read')); reader.readAsDataURL(blob); });
}
async function preparePhoto(file: File): Promise<string> {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 8_000_000) throw new Error('image');
  const bitmap = await createImageBitmap(file);
  try {
    if (!bitmap.width || !bitmap.height || bitmap.width * bitmap.height > 40_000_000) throw new Error('size');
    const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas'); canvas.width = Math.max(1, Math.round(bitmap.width * scale)); canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d'); if (!context) throw new Error('canvas');
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((value) => value ? resolve(value) : reject(new Error('image')), 'image/jpeg', 0.8));
    if (blob.size > 2_000_000) throw new Error('size');
    return await dataUrl(blob);
  } finally { bitmap.close(); }
}

export function LearningTutor() {
  const language = useLanguage();
  const t = texts[language];
  const m = mediaText[language];
  const status = useQuery({ queryKey: ['learning', 'tutor-status'], queryFn: () => get<{ configured: boolean; entitled: boolean }>('/learning/tutor/status'), retry: false });
  const [question, setQuestion] = useState('');
  const [consent, setConsent] = useState(false);
  const [reply, setReply] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const [attachment, setAttachment] = useState<Attachment | null>(null);
  const [mediaError, setMediaError] = useState(false);
  const [recording, setRecording] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const recorder = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; if (timer.current) clearTimeout(timer.current); if (recorder.current?.state === 'recording') recorder.current.stop(); stream.current?.getTracks().forEach((track) => track.stop()); }; }, []);
  async function selectPhoto(file: File | undefined) {
    if (!file) return;
    setMediaError(false); setAttachment(null); setPreparing(true);
    try { const data = await preparePhoto(file); if (mounted.current) setAttachment({ kind: 'image', data }); } catch { if (mounted.current) setMediaError(true); } finally { if (mounted.current) setPreparing(false); }
  }
  async function startRecording() {
    if (pending || recording || preparing) return;
    setMediaError(false); setAttachment(null);
    try {
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') throw new Error('unsupported');
      const allowed = ['audio/webm', 'audio/mp4', 'audio/ogg'].find((type) => MediaRecorder.isTypeSupported(type));
      if (!allowed) throw new Error('unsupported');
      const capture = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!mounted.current) { capture.getTracks().forEach((track) => track.stop()); return; }
      stream.current = capture;
      const current = new MediaRecorder(capture, { mimeType: allowed }); recorder.current = current;
      const chunks: Blob[] = [];
      current.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
      current.onerror = () => { if (mounted.current) setMediaError(true); };
      current.onstop = () => {
        if (timer.current) clearTimeout(timer.current); timer.current = null;
        capture.getTracks().forEach((track) => track.stop()); stream.current = null;
        if (!mounted.current) return;
        setRecording(false);
        const blob = new Blob(chunks, { type: allowed });
        if (!blob.size || blob.size > 1_500_000) { setMediaError(true); return; }
        void dataUrl(blob).then((data) => { if (mounted.current) setAttachment({ kind: 'audio', data }); }).catch(() => { if (mounted.current) setMediaError(true); });
      };
      current.start(); setRecording(true);
      timer.current = setTimeout(() => { if (current.state === 'recording') current.stop(); }, 60_000);
    } catch { stream.current?.getTracks().forEach((track) => track.stop()); stream.current = null; if (mounted.current) { setMediaError(true); setRecording(false); } }
  }
  function stopRecording() { if (recorder.current?.state === 'recording') recorder.current.stop(); }
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!consent || pending || recording || preparing || (!attachment && question.trim().length < 2)) return;
    setPending(true); setError(false); setReply('');
    try {
      const result = await post<{ reply: string }>('/learning/tutor/question', { question: question.trim().length >= 2 ? question.trim() : m.auto, language, consent: true, ...(attachment ? { [attachment.kind]: attachment.data } : {}) });
      setReply(result.reply);
    } catch { setError(true); } finally { setPending(false); }
  }
  return <Card className="card-pad learning-tutor">
    <h2><Bot size={20} aria-hidden="true" /> {t.title}</h2>
    <p>{t.description}</p><p className="learning-tutor-privacy">{t.privacy} {m.warning}</p>
    {status.isLoading ? <p role="status">…</p> : status.isError || !status.data?.configured ? <p role="status">{t.unavailable}</p> : !status.data.entitled ? <p role="status">{t.paid}</p> : <>
      <p className="small muted">{t.configured}</p>
      <form onSubmit={submit} className="learning-tutor-form">
        <label htmlFor="tutor-question">{t.label}</label>
        <textarea id="tutor-question" className="input" rows={4} maxLength={1800} value={question} onChange={(event) => setQuestion(event.target.value)} placeholder={t.placeholder} />
        <div className="row gap-8 wrap">
          <label className="btn btn-secondary" style={{ cursor: recording || pending || preparing ? 'not-allowed' : 'pointer' }}><ImagePlus size={16} /> {m.photo}<input type="file" accept="image/jpeg,image/png,image/webp" hidden disabled={recording || pending || preparing} onChange={(event) => { void selectPhoto(event.target.files?.[0]); event.target.value = ''; }} /></label>
          {recording ? <Button type="button" icon={Square} onClick={stopRecording}>{m.stop}</Button> : <Button type="button" icon={Mic} disabled={pending || preparing} onClick={() => void startRecording()}>{m.record}</Button>}
        </div>
        {recording && <p role="status">{m.recording}</p>}
        {attachment && <div className="row gap-8 wrap"><span>{attachment.kind === 'image' ? m.readyPhoto : m.readyAudio}</span><Button type="button" variant="ghost" disabled={pending} onClick={() => setAttachment(null)}>{m.remove}</Button></div>}
        {mediaError && <p role="alert">{m.error}</p>}
        <label className="learning-tutor-consent"><input type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)} /> <span>{t.consent}</span></label>
        <Button variant="primary" type="submit" icon={Send} disabled={!consent || pending || recording || preparing || (!attachment && question.trim().length < 2)}>{pending ? t.waiting : t.send}</Button>
      </form>
      {error && <p role="alert">{t.retry}</p>}
      {reply && <div className="learning-tutor-answer" role="status"><strong>{t.answer}</strong><p>{reply}</p><Button variant="ghost" onClick={() => setReply('')}>{t.clear}</Button></div>}
    </>}
  </Card>;
}
