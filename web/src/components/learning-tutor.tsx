import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle, ArrowUp, Bot, Check, Clock3, ImagePlus, Mic, Plus, ShieldCheck, Square, Trash2,
} from 'lucide-react';
import { ApiError, del, get, post } from '../lib/api';
import { useLanguage } from '../lib/language';
import { Button, Card } from './ui';

const copy = {
  fr: {
    title: 'Assistant pédagogique', you: 'Vous', modelLabel: 'Tuteur IA', attachmentPrompt: 'Aidez-moi à comprendre cette image.', endedNote: 'Le fil est conservé jusqu’à sa suppression.', subtitle: 'Un tuteur IA qui vous accompagne pas à pas.', privacy: 'Vos messages et les réponses sont conservés dans votre espace et transmis à OpenAI pour garder le contexte de la discussion. La dictée vocale est écrite dans le champ; si la dictée du navigateur n’est pas disponible, le court enregistrement est transmis à OpenAI uniquement pour transcription, puis n’est pas conservé. Aucun dossier scolaire n’est ajouté automatiquement. Évitez les noms, coordonnées, notes et informations confidentielles. Vous pouvez supprimer un échange à tout moment.', consent: 'J’accepte que mes messages et le contexte soient transmis à OpenAI et enregistrés dans mon espace, ainsi que l’envoi de ma voix à OpenAI uniquement si la transcription du navigateur n’est pas disponible.', conversations: 'Vos conversations', newChat: 'Nouvelle conversation', newChatShort: 'Nouveau chat', emptyHistory: 'Vos échanges récents apparaîtront ici.', welcome: 'Que souhaitez-vous apprendre ?', welcomeText: 'Posez une question, dictez-la ou joignez une image. Je m’appuierai sur le contexte de cette conversation jusqu’à ce que vous la terminiez.', label: 'Votre message', placeholder: 'Écrivez ou dictez votre question…', send: 'Envoyer', sending: 'Réponse en cours…', end: 'Terminer', resume: 'Reprendre cette discussion', ended: 'Conversation terminée', active: 'En cours', noMessages: 'La discussion commence ici. Choisissez une idée ou écrivez votre question.', suggestions: [
      { label: 'Comprendre une notion', prompt: 'Explique-moi une notion pas à pas : ' },
      { label: 'Débloquer un exercice', prompt: 'Aide-moi à démarrer cet exercice sans me donner la réponse : ' },
      { label: 'Réviser un cours', prompt: 'Aide-moi à réviser ce sujet avec quelques questions : ' },
    ], dictate: 'Dicter à voix haute', recordVoice: 'Enregistrer un vocal', stopVoice: 'Arrêter', listening: 'Je vous écoute — vos paroles apparaissent dans le champ.', browserSpeech: 'La dictée est convertie en texte par votre navigateur.', recording: 'Enregistrement en cours · 60 s maximum', transcribing: 'Transcription du vocal…', photo: 'Ajouter une image', photoReady: 'Image prête (utilisée pour cette réponse, non conservée)', audioReady: 'Vocal prêt à être transcrit', remove: 'Retirer', voiceError: 'Le microphone ou la transcription est indisponible. Vérifiez les autorisations et réessayez.', acceptFirst: 'Acceptez d’abord le partage et l’enregistrement de cette conversation.', consentRequired: 'Cochez la case de consentement avant d’envoyer un message.', retry: 'Une erreur est survenue. Votre texte est conservé; vous pouvez réessayer.', unavailable: 'Le tuteur pédagogique est indisponible ou n’a pas encore été configuré.', paid: 'Le tuteur IA est réservé aux établissements disposant d’un abonnement actif. Contactez votre direction.', configured: 'Les conversations sont enregistrées automatiquement dans votre espace.', saved: 'Enregistré', delete: 'Supprimer la conversation', deleteConfirm: 'Supprimer définitivement cet échange et tous ses messages ?', deleteError: 'Impossible de supprimer cette conversation.', endError: 'Impossible de terminer cette conversation.', resumeError: 'Impossible de reprendre cette conversation.', historyError: 'Impossible de charger l’historique.', attachmentError: 'Impossible de lire cette pièce jointe.', recent: 'Récent', sendingVoice: 'Transcription en cours…', deleteTitle: 'Supprimer', sendHint: 'Entrée pour envoyer · Maj + Entrée pour aller à la ligne',
  },
  en: {
    title: 'Learning assistant', you: 'You', modelLabel: 'AI tutor', attachmentPrompt: 'Help me understand this image.', endedNote: 'This conversation is saved until you delete it.', subtitle: 'An AI tutor that guides you step by step.', privacy: 'Your messages and replies are saved in your account and sent to OpenAI so the conversation keeps its context. Dictation appears in the text box; if browser dictation is unavailable, a short recording is sent to OpenAI only for transcription and is not kept. School records are never added automatically. Avoid names, contact details, grades and confidential information. You can delete a conversation at any time.', consent: 'I agree to send my messages and context to OpenAI and save them in my account; if browser dictation is unavailable, a voice recording may be sent to OpenAI only for transcription.', conversations: 'Your conversations', newChat: 'New conversation', newChatShort: 'New chat', emptyHistory: 'Recent chats will appear here.', welcome: 'What would you like to learn?', welcomeText: 'Ask a question, dictate it or attach an image. I will use this conversation’s context until you end it.', label: 'Your message', placeholder: 'Write or dictate your question…', send: 'Send', sending: 'Thinking…', end: 'End chat', resume: 'Resume this conversation', ended: 'Conversation ended', active: 'In progress', noMessages: 'Your conversation starts here. Choose a suggestion or write your question.', suggestions: [
      { label: 'Understand a concept', prompt: 'Explain this concept step by step: ' },
      { label: 'Get unstuck', prompt: 'Help me start this exercise without giving me the answer: ' },
      { label: 'Review a lesson', prompt: 'Help me review this topic with a few questions: ' },
    ], dictate: 'Dictate by voice', recordVoice: 'Record a voice note', stopVoice: 'Stop', listening: 'Listening — your words appear in the text box.', browserSpeech: 'Dictation is converted to text by your browser.', recording: 'Recording · 60 seconds maximum', transcribing: 'Transcribing voice note…', photo: 'Add an image', photoReady: 'Image ready (used for this reply, not stored)', audioReady: 'Voice note ready to transcribe', remove: 'Remove', voiceError: 'The microphone or transcription is unavailable. Check permissions and try again.', acceptFirst: 'Please accept conversation sharing and storage first.', consentRequired: 'Check the consent box before sending a message.', retry: 'Something went wrong. Your text is kept so you can try again.', unavailable: 'The learning tutor is unavailable or has not been configured.', paid: 'The AI tutor requires an active school subscription. Contact your school.', configured: 'Conversations are saved automatically in your account.', saved: 'Saved', delete: 'Delete conversation', deleteConfirm: 'Permanently delete this conversation and all its messages?', deleteError: 'Could not delete this conversation.', endError: 'Could not end this conversation.', resumeError: 'Could not resume this conversation.', historyError: 'Could not load conversation history.', attachmentError: 'Could not read this attachment.', recent: 'Recent', sendingVoice: 'Transcribing…', deleteTitle: 'Delete', sendHint: 'Enter to send · Shift + Enter for a new line',
  },
  sw: {
    title: 'Msaidizi wa masomo', you: 'Wewe', modelLabel: 'Mwalimu wa AI', attachmentPrompt: 'Nisaidie kuelewa picha hii.', endedNote: 'Mazungumzo haya yamehifadhiwa hadi uyafute.', subtitle: 'Mwalimu wa AI anayekuongoza hatua kwa hatua.', privacy: 'Ujumbe na majibu huhifadhiwa kwenye akaunti yako na kutumwa kwa OpenAI ili mazungumzo yakumbuke muktadha. Matamshi huandikwa kwenye kisanduku; ikiwa matamshi ya kivinjari hayapatikani, rekodi fupi hutumwa kwa OpenAI kwa unakili tu na haijahifadhiwa. Taarifa za shule haziongezwi moja kwa moja. Epuka majina, mawasiliano, alama na taarifa za siri. Unaweza kufuta mazungumzo wakati wowote.', consent: 'Ninakubali ujumbe na muktadha vitumwe kwa OpenAI na vihifadhiwe kwenye akaunti yangu; ikiwa matamshi ya kivinjari hayapatikani, sauti inaweza kutumwa kwa OpenAI kwa unakili tu.', conversations: 'Mazungumzo yako', newChat: 'Mazungumzo mapya', newChatShort: 'Mazungumzo mapya', emptyHistory: 'Mazungumzo yako ya hivi karibuni yataonekana hapa.', welcome: 'Ungependa kujifunza nini?', welcomeText: 'Uliza swali, litamke au ongeza picha. Nitatumia muktadha huu hadi umalize mazungumzo.', label: 'Ujumbe wako', placeholder: 'Andika au tamka swali lako…', send: 'Tuma', sending: 'Ninafikiria…', end: 'Maliza', resume: 'Endelea na mazungumzo haya', ended: 'Mazungumzo yameisha', active: 'Inaendelea', noMessages: 'Mazungumzo yanaanzia hapa. Chagua wazo au andika swali lako.', suggestions: [
      { label: 'Elewa dhana', prompt: 'Nieleze dhana hii hatua kwa hatua: ' },
      { label: 'Pata mwanzo', prompt: 'Nisaidie kuanza zoezi hili bila kunipa jibu: ' },
      { label: 'Rudia somo', prompt: 'Nisaidie kurudia mada hii kwa maswali machache: ' },
    ], dictate: 'Tamka swali', recordVoice: 'Rekodi ujumbe wa sauti', stopVoice: 'Simamisha', listening: 'Ninasikiliza — maneno yako yanaonekana kwenye kisanduku.', browserSpeech: 'Matamshi yanabadilishwa kuwa maandishi na kivinjari chako.', recording: 'Inarekodi · sekunde 60 upeo', transcribing: 'Inanakili sauti…', photo: 'Ongeza picha', photoReady: 'Picha tayari (itatumika kwa jibu hili tu)', audioReady: 'Sauti tayari kunakiliwa', remove: 'Ondoa', voiceError: 'Kipaza sauti au unakili haupatikani. Angalia ruhusa ujaribu tena.', acceptFirst: 'Kubali kushiriki na kuhifadhi mazungumzo kwanza.', consentRequired: 'Weka alama ya ridhaa kabla ya kutuma ujumbe.', retry: 'Hitilafu imetokea. Ujumbe wako umehifadhiwa ili ujaribu tena.', unavailable: 'Msaidizi wa masomo hapatikani au hajas sanidiwa.', paid: 'Msaidizi wa AI unahitaji usajili wa shule ulio hai. Wasiliana na shule.', configured: 'Mazungumzo huhifadhiwa kiotomatiki kwenye akaunti yako.', saved: 'Imehifadhiwa', delete: 'Futa mazungumzo', deleteConfirm: 'Futa mazungumzo haya na ujumbe wake kabisa?', deleteError: 'Imeshindikana kufuta mazungumzo.', endError: 'Imeshindikana kumaliza mazungumzo.', resumeError: 'Imeshindikana kuendelea na mazungumzo.', historyError: 'Imeshindikana kupakia historia.', attachmentError: 'Imeshindikana kusoma kiambatisho.', recent: 'Hivi karibuni', sendingVoice: 'Inanakili…', deleteTitle: 'Futa', sendHint: 'Enter kutuma · Shift + Enter kwenda mstari mpya',
  },
  ar: {
    title: 'المساعد التعليمي', you: 'أنت', modelLabel: 'مدرّس ذكي', attachmentPrompt: 'ساعدني على فهم هذه الصورة.', endedNote: 'ستبقى المحادثة محفوظة حتى تحذفها.', subtitle: 'مدرّس ذكاء اصطناعي يرافقك خطوة بخطوة.', privacy: 'تُحفظ رسائلك وإجابات المساعد في حسابك وتُرسل إلى OpenAI للحفاظ على سياق المحادثة. يظهر الإملاء في حقل النص؛ وإذا لم يتوفر إملاء المتصفح، يُرسل تسجيل قصير إلى OpenAI للتحويل إلى نص فقط ولا يُحتفظ به. ولا تُضاف سجلات المدرسة تلقائياً. تجنب الأسماء وبيانات الاتصال والدرجات والمعلومات السرية. يمكنك حذف المحادثة في أي وقت.', consent: 'أوافق على إرسال رسائلي وسياق المحادثة إلى OpenAI وحفظها في حسابي؛ وإذا لم يتوفر إملاء المتصفح، فقد يُرسل الصوت إلى OpenAI للتحويل إلى نص فقط.', conversations: 'محادثاتك', newChat: 'محادثة جديدة', newChatShort: 'جديد', emptyHistory: 'ستظهر المحادثات الأخيرة هنا.', welcome: 'ماذا تريد أن تتعلم؟', welcomeText: 'اكتب سؤالك أو أمْلِه أو أرفق صورة. سأحافظ على سياق هذه المحادثة حتى تنهيها.', label: 'رسالتك', placeholder: 'اكتب سؤالك أو أمْلِه…', send: 'إرسال', sending: 'جارٍ التفكير…', end: 'إنهاء المحادثة', resume: 'متابعة هذه المحادثة', ended: 'انتهت المحادثة', active: 'جارية', noMessages: 'تبدأ المحادثة هنا. اختر فكرة أو اكتب سؤالك.', suggestions: [
      { label: 'فهم مفهوم', prompt: 'اشرح لي هذا المفهوم خطوة بخطوة: ' },
      { label: 'ابدأ الحل', prompt: 'ساعدني على البدء دون إعطائي الإجابة: ' },
      { label: 'مراجعة درس', prompt: 'ساعدني على مراجعة هذا الموضوع ببعض الأسئلة: ' },
    ], dictate: 'الإملاء الصوتي', recordVoice: 'تسجيل صوتي', stopVoice: 'إيقاف', listening: 'أستمع إليك — تظهر كلماتك في الحقل.', browserSpeech: 'يحوّل المتصفح كلامك إلى نص.', recording: 'جارٍ التسجيل · ٦٠ ثانية كحد أقصى', transcribing: 'جارٍ تحويل الصوت إلى نص…', photo: 'إضافة صورة', photoReady: 'الصورة جاهزة (تُستخدم لهذه الإجابة ولا تُحفظ)', audioReady: 'التسجيل جاهز للتحويل إلى نص', remove: 'إزالة', voiceError: 'الميكروفون أو تحويل الصوت غير متاح. تحقق من الإذن وحاول مرة أخرى.', acceptFirst: 'وافق أولاً على مشاركة المحادثة وحفظها.', consentRequired: 'حدد مربع الموافقة قبل إرسال الرسالة.', retry: 'حدث خطأ. تم الاحتفاظ بنصك لتتمكن من إعادة المحاولة.', unavailable: 'المساعد التعليمي غير متاح أو لم تتم تهيئته.', paid: 'يتطلب المساعد اشتراكاً مدرسياً فعالاً. تواصل مع الإدارة.', configured: 'تُحفظ المحادثات تلقائياً في حسابك.', saved: 'محفوظ', delete: 'حذف المحادثة', deleteConfirm: 'هل تريد حذف هذه المحادثة وجميع رسائلها نهائياً؟', deleteError: 'تعذر حذف المحادثة.', endError: 'تعذر إنهاء المحادثة.', resumeError: 'تعذر استئناف المحادثة.', historyError: 'تعذر تحميل المحادثات.', attachmentError: 'تعذرت قراءة المرفق.', recent: 'الأخيرة', sendingVoice: 'جارٍ تحويل الصوت…', deleteTitle: 'حذف', sendHint: 'Enter للإرسال · Shift + Enter لسطر جديد',
  },
  pt: {
    title: 'Assistente pedagógico', you: 'Você', modelLabel: 'Tutor de IA', attachmentPrompt: 'Ajude-me a compreender esta imagem.', endedNote: 'A conversa fica guardada até a apagar.', subtitle: 'Um tutor de IA que o orienta passo a passo.', privacy: 'As suas mensagens e respostas ficam guardadas na sua conta e são enviadas à OpenAI para manter o contexto. A voz é transcrita no campo; se o ditado do navegador não estiver disponível, uma gravação curta é enviada à OpenAI apenas para transcrição e não é guardada. Nenhum registo escolar é adicionado automaticamente. Evite nomes, contactos, notas e informações confidenciais. Pode apagar uma conversa a qualquer momento.', consent: 'Aceito que as minhas mensagens e o contexto sejam enviados à OpenAI e guardados na minha conta; se o ditado do navegador não estiver disponível, a voz poderá ser enviada à OpenAI apenas para transcrição.', conversations: 'As suas conversas', newChat: 'Nova conversa', newChatShort: 'Nova conversa', emptyHistory: 'As conversas recentes aparecerão aqui.', welcome: 'O que gostaria de aprender?', welcomeText: 'Faça uma pergunta, dite-a ou anexe uma imagem. Vou usar o contexto desta conversa até a terminar.', label: 'A sua mensagem', placeholder: 'Escreva ou dite a sua pergunta…', send: 'Enviar', sending: 'A preparar resposta…', end: 'Terminar conversa', resume: 'Retomar esta conversa', ended: 'Conversa terminada', active: 'Em curso', noMessages: 'A conversa começa aqui. Escolha uma ideia ou escreva a sua pergunta.', suggestions: [
      { label: 'Compreender um conceito', prompt: 'Explique-me este conceito passo a passo: ' },
      { label: 'Desbloquear um exercício', prompt: 'Ajude-me a começar sem me dar a resposta: ' },
      { label: 'Rever uma aula', prompt: 'Ajude-me a rever este tema com algumas perguntas: ' },
    ], dictate: 'Ditado por voz', recordVoice: 'Gravar áudio', stopVoice: 'Parar', listening: 'Estou a ouvir — as palavras aparecem no campo.', browserSpeech: 'O navegador converte a fala em texto.', recording: 'A gravar · máximo 60 s', transcribing: 'A transcrever áudio…', photo: 'Adicionar imagem', photoReady: 'Imagem pronta (usada nesta resposta, não guardada)', audioReady: 'Áudio pronto para transcrição', remove: 'Remover', voiceError: 'O microfone ou a transcrição não está disponível. Verifique as permissões e tente novamente.', acceptFirst: 'Aceite primeiro a partilha e o armazenamento da conversa.', consentRequired: 'Marque a caixa de consentimento antes de enviar.', retry: 'Ocorreu um erro. O seu texto foi mantido para tentar novamente.', unavailable: 'O assistente pedagógico está indisponível ou não foi configurado.', paid: 'O tutor de IA requer uma subscrição institucional ativa. Contacte a direção.', configured: 'As conversas são guardadas automaticamente na sua conta.', saved: 'Guardado', delete: 'Apagar conversa', deleteConfirm: 'Apagar definitivamente esta conversa e todas as mensagens?', deleteError: 'Não foi possível apagar a conversa.', endError: 'Não foi possível terminar a conversa.', resumeError: 'Não foi possível retomar a conversa.', historyError: 'Não foi possível carregar o histórico.', attachmentError: 'Não foi possível ler o anexo.', recent: 'Recentes', sendingVoice: 'A transcrever…', deleteTitle: 'Apagar', sendHint: 'Enter para enviar · Shift + Enter para nova linha',
  },
} as const;

type Attachment = { kind: 'image'; data: string };
type TutorMessage = { id: string; role: 'user' | 'assistant'; content: string; createdAt: string };
type Conversation = { id: string; title: string; status: 'active' | 'ended'; createdAt: string; updatedAt: string; endedAt?: string | null; messageCount: number };
type ConversationList = { items: Conversation[]; activeId: string | null };
type ThreadData = { conversation: Conversation; messages: TutorMessage[] };
type SpeechAlternativeLike = { transcript?: string };
type SpeechResultLike = { isFinal: boolean; length: number; [index: number]: SpeechAlternativeLike };
type SpeechEventLike = { resultIndex: number; results: ArrayLike<SpeechResultLike> };
type SpeechRecognitionLike = {
  lang: string; continuous: boolean; interimResults: boolean;
  onresult: ((event: SpeechEventLike) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void; stop: () => void; abort: () => void;
};
type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;
type SpeechWindow = Window & { SpeechRecognition?: SpeechRecognitionConstructor; webkitSpeechRecognition?: SpeechRecognitionConstructor };

const SPEECH_LANG: Record<string, string> = { fr: 'fr-FR', en: 'en-US', sw: 'sw-KE', ar: 'ar', pt: 'pt-PT' };
const conversationListKey = ['learning', 'tutor-conversations'];
const threadKey = (id: string | null) => ['learning', 'tutor-conversation', id];
const historyLimit = 30;

function dataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('read'));
    reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('read'));
    reader.readAsDataURL(blob);
  });
}

async function preparePhoto(file: File): Promise<string> {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 8_000_000) throw new Error('image');
  const bitmap = await createImageBitmap(file);
  try {
    if (!bitmap.width || !bitmap.height || bitmap.width * bitmap.height > 40_000_000) throw new Error('size');
    const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('canvas');
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((value) => value ? resolve(value) : reject(new Error('image')), 'image/jpeg', 0.8));
    if (blob.size > 2_000_000) throw new Error('size');
    return dataUrl(blob);
  } finally { bitmap.close(); }
}

function appendTranscript(existing: string, transcript: string) {
  return [existing.trim(), transcript.trim()].filter(Boolean).join(existing.trim() ? ' ' : '').slice(0, 1800);
}

function formatTime(value: string | undefined, language: string) {
  if (!value) return '';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  const locale = language === 'fr' ? 'fr-FR' : language === 'sw' ? 'sw-KE' : language === 'ar' ? 'ar' : language === 'pt' ? 'pt-PT' : 'en-US';
  return new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' }).format(date);
}

type MessageBlock = { type: 'paragraph' | 'heading' | 'quote' | 'unordered' | 'ordered' | 'code'; text: string };

function inlineMarkdown(text: string): ReactNode[] {
  const parts: ReactNode[] = [];
  const pattern = /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|\*\*([^*]+)\*\*|__([^_]+)__|`([^`]+)`|\*([^*]+)\*|_([^_]+)_/g;
  let cursor = 0;
  for (const match of text.matchAll(pattern)) {
    const index = match.index ?? 0;
    if (index > cursor) parts.push(text.slice(cursor, index));
    const key = `${index}-${match[0].length}`;
    if (match[2]) parts.push(<a key={key} href={match[2]} target="_blank" rel="noreferrer noopener">{match[1]}</a>);
    else if (match[3] || match[4]) parts.push(<strong key={key}>{match[3] ?? match[4]}</strong>);
    else if (match[5]) parts.push(<code key={key}>{match[5]}</code>);
    else if (match[6] || match[7]) parts.push(<em key={key}>{match[6] ?? match[7]}</em>);
    cursor = index + match[0].length;
  }
  if (cursor < text.length) parts.push(text.slice(cursor));
  return parts;
}

function parseMessageBlocks(content: string): MessageBlock[] {
  const blocks: MessageBlock[] = [];
  let paragraph: string[] = [];
  let list: { type: 'unordered' | 'ordered'; items: string[] } | null = null;
  let code: string[] = [];
  let inCode = false;
  const flushParagraph = () => {
    if (paragraph.length) blocks.push({ type: 'paragraph', text: paragraph.join(' ') });
    paragraph = [];
  };
  const flushList = () => {
    if (list) blocks.push({ type: list.type, text: list.items.join('\n') });
    list = null;
  };
  for (const line of content.split(/\r?\n/)) {
    if (/^\s*```/.test(line)) {
      flushParagraph(); flushList();
      if (inCode) { blocks.push({ type: 'code', text: code.join('\n') }); code = []; inCode = false; }
      else inCode = true;
      continue;
    }
    if (inCode) { code.push(line); continue; }
    if (!line.trim()) { flushParagraph(); flushList(); continue; }
    const heading = line.match(/^\s{0,3}#{1,3}\s+(.+)$/);
    if (heading) { flushParagraph(); flushList(); blocks.push({ type: 'heading', text: heading[1] }); continue; }
    const quote = line.match(/^\s*>\s?(.*)$/);
    if (quote) { flushParagraph(); flushList(); blocks.push({ type: 'quote', text: quote[1] }); continue; }
    const item = line.match(/^\s*(?:[-*+]\s+|\d+[.)]\s+)(.+)$/);
    if (item) {
      flushParagraph();
      const type = /^\s*\d/.test(line) ? 'ordered' : 'unordered';
      if (list && list.type !== type) flushList();
      list ??= { type, items: [] };
      list.items.push(item[1]);
      continue;
    }
    flushList(); paragraph.push(line);
  }
  flushParagraph(); flushList();
  if (code.length || inCode) blocks.push({ type: 'code', text: code.join('\n') });
  return blocks;
}

function MessageContent({ content, markdown }: { content: string; markdown: boolean }) {
  if (!markdown) return <p>{content}</p>;
  return <div className="learning-tutor-rich-text">
    {parseMessageBlocks(content).map((block, index) => {
      if (block.type === 'code') return <pre key={index}><code>{block.text}</code></pre>;
      if (block.type === 'heading') return <h4 key={index}>{inlineMarkdown(block.text)}</h4>;
      if (block.type === 'quote') return <blockquote key={index}>{inlineMarkdown(block.text)}</blockquote>;
      if (block.type === 'unordered' || block.type === 'ordered') {
        const List = block.type === 'unordered' ? 'ul' : 'ol';
        return <List key={index}>{block.text.split('\n').map((item, itemIndex) => <li key={itemIndex}>{inlineMarkdown(item)}</li>)}</List>;
      }
      return <p key={index}>{inlineMarkdown(block.text)}</p>;
    })}
  </div>;
}

export function LearningTutor() {
  const language = useLanguage();
  const t = copy[language];
  const queryClient = useQueryClient();
  const status = useQuery({ queryKey: ['learning', 'tutor-status'], queryFn: () => get<{ configured: boolean; entitled: boolean }>('/learning/tutor/status'), retry: false });
  const conversations = useQuery<ConversationList>({
    queryKey: conversationListKey,
    queryFn: () => get<ConversationList>('/learning/tutor/conversations'),
    enabled: Boolean(status.data?.configured && status.data?.entitled),
    retry: false,
  });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const conversationId = selectedId === null ? conversations.data?.activeId ?? null : selectedId || null;
  const thread = useQuery<ThreadData>({
    queryKey: threadKey(conversationId),
    queryFn: () => get<ThreadData>(`/learning/tutor/conversations/${encodeURIComponent(conversationId!)}`),
    enabled: Boolean(conversationId),
    retry: false,
  });
  const [question, setQuestion] = useState('');
  const [consent, setConsent] = useState(false);
  const [attachment, setAttachment] = useState<Attachment | null>(null);
  const [mediaError, setMediaError] = useState(false);
  const [voiceMessage, setVoiceMessage] = useState('');
  const [dictating, setDictating] = useState(false);
  const [recording, setRecording] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [pending, setPending] = useState(false);
  const [sendingText, setSendingText] = useState('');
  const [error, setError] = useState('');
  const [actionPending, setActionPending] = useState(false);
  const speechRecognition = useRef<SpeechRecognitionLike | null>(null);
  const dictationActive = useRef(false);
  const dictationBase = useRef('');
  const dictationFinal = useRef('');
  const speechRestartTimer = useRef<number | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const recorderTimer = useRef<number | null>(null);
  const mounted = useRef(true);
  const scrollArea = useRef<HTMLDivElement | null>(null);
  const composer = useRef<HTMLTextAreaElement | null>(null);
  const form = useRef<HTMLFormElement | null>(null);
  const speechCtor = typeof window === 'undefined' ? undefined
    : (window as SpeechWindow).SpeechRecognition ?? (window as SpeechWindow).webkitSpeechRecognition;

  const items = conversations.data?.items ?? [];
  const selectedConversation = thread.data?.conversation ?? items.find((item) => item.id === conversationId) ?? null;
  const messages = thread.data?.messages ?? [];
  const ended = selectedConversation?.status === 'ended';
  const isBusy = pending || preparing || recording || dictating || actionPending || thread.isFetching;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (speechRestartTimer.current !== null) window.clearTimeout(speechRestartTimer.current);
      if (recorderTimer.current !== null) window.clearTimeout(recorderTimer.current);
      dictationActive.current = false;
      try { speechRecognition.current?.abort(); } catch { /* already stopped */ }
      if (recorder.current?.state === 'recording') recorder.current.stop();
      stream.current?.getTracks().forEach((track) => track.stop());
    };
  }, []);

  useEffect(() => {
    const element = scrollArea.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [messages, pending, sendingText, thread.isFetching]);

  async function selectPhoto(file: File | undefined) {
    if (!file) return;
    setMediaError(false);
    setError('');
    setAttachment(null);
    setPreparing(true);
    try {
      const data = await preparePhoto(file);
      if (mounted.current) setAttachment({ kind: 'image', data });
    } catch {
      if (mounted.current) setError(t.attachmentError);
    } finally {
      if (mounted.current) setPreparing(false);
    }
  }

  async function transcribeRecordedVoice(blob: Blob) {
    if (!blob.size || blob.size > 1_500_000) { setMediaError(true); return; }
    try {
      const data = await dataUrl(blob);
      setPreparing(true);
      const result = await post<{ transcript: string }>('/learning/tutor/transcribe', { audio: data, consent: true });
      if (!mounted.current) return;
      setQuestion((current) => appendTranscript(current, result.transcript));
      setMediaError(false);
      setVoiceMessage('');
    } catch {
      if (mounted.current) setMediaError(true);
    } finally {
      if (mounted.current) setPreparing(false);
    }
  }

  async function startRecording() {
    if (pending || recording || preparing || !consent) {
      if (!consent) setError(t.acceptFirst);
      return;
    }
    setError('');
    setMediaError(false);
    setAttachment(null);
    try {
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') throw new Error('unsupported');
      const mime = ['audio/webm', 'audio/mp4', 'audio/ogg'].find((type) => MediaRecorder.isTypeSupported(type));
      if (!mime) throw new Error('unsupported');
      const capture = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!mounted.current) { capture.getTracks().forEach((track) => track.stop()); return; }
      stream.current = capture;
      const current = new MediaRecorder(capture, { mimeType: mime });
      recorder.current = current;
      const chunks: Blob[] = [];
      current.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
      current.onerror = () => { if (mounted.current) setMediaError(true); };
      current.onstop = () => {
        if (recorderTimer.current !== null) window.clearTimeout(recorderTimer.current);
        recorderTimer.current = null;
        capture.getTracks().forEach((track) => track.stop());
        stream.current = null;
        if (!mounted.current) return;
        setRecording(false);
        void transcribeRecordedVoice(new Blob(chunks, { type: mime }));
      };
      current.start();
      setRecording(true);
      recorderTimer.current = window.setTimeout(() => { if (current.state === 'recording') current.stop(); }, 60_000);
    } catch {
      stream.current?.getTracks().forEach((track) => track.stop());
      stream.current = null;
      if (mounted.current) setMediaError(true);
    }
  }

  function startDictation() {
    if (pending || preparing || recording || dictating) return;
    if (!consent) { setError(t.acceptFirst); return; }
    if (!speechCtor) { void startRecording(); return; }
    setError('');
    setMediaError(false);
    setAttachment(null);
    dictationBase.current = question.trim() ? `${question.trim()} ` : '';
    dictationFinal.current = '';
    dictationActive.current = true;
    const recognition = new speechCtor();
    recognition.lang = SPEECH_LANG[language] ?? language;
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.onresult = (event) => {
      let finalChunk = '';
      let interimChunk = '';
      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        const result = event.results[index];
        const transcript = result[0]?.transcript ?? '';
        if (result.isFinal) finalChunk += transcript;
        else interimChunk += transcript;
      }
      dictationFinal.current += finalChunk;
      setVoiceMessage(interimChunk);
      setQuestion(`${dictationBase.current}${dictationFinal.current}${interimChunk}`.slice(0, 1800));
    };
    recognition.onerror = (event) => {
      if (event.error === 'no-speech' || event.error === 'aborted') return;
      dictationActive.current = false;
      if (mounted.current) setMediaError(true);
    };
    recognition.onend = () => {
      if (dictationActive.current && speechRecognition.current === recognition) {
        speechRestartTimer.current = window.setTimeout(() => {
          try { recognition.start(); } catch { dictationActive.current = false; }
        }, 250);
        return;
      }
      if (mounted.current) {
        setQuestion(`${dictationBase.current}${dictationFinal.current}`.slice(0, 1800));
        setVoiceMessage('');
        setDictating(false);
      }
      if (speechRecognition.current === recognition) speechRecognition.current = null;
    };
    speechRecognition.current = recognition;
    try {
      recognition.start();
      setDictating(true);
    } catch {
      dictationActive.current = false;
      speechRecognition.current = null;
      setMediaError(true);
    }
  }

  function stopVoice() {
    if (dictationActive.current) {
      dictationActive.current = false;
      if (speechRestartTimer.current !== null) window.clearTimeout(speechRestartTimer.current);
      speechRestartTimer.current = null;
      try { speechRecognition.current?.stop(); } catch { setDictating(false); }
    } else if (recorder.current?.state === 'recording') {
      recorder.current.stop();
    }
  }

  async function startNewConversation() {
    if (isBusy) return;
    setActionPending(true);
    setError('');
    stopVoice();
    try {
      const result = await post<{ conversation: Conversation }>('/learning/tutor/conversations', {});
      setSelectedId(result.conversation.id);
      setQuestion('');
      setAttachment(null);
      setVoiceMessage('');
      await queryClient.invalidateQueries({ queryKey: conversationListKey });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t.retry);
    } finally { setActionPending(false); }
  }

  async function endConversation() {
    if (!conversationId || isBusy) return;
    setActionPending(true);
    setError('');
    try {
      await post(`/learning/tutor/conversations/${encodeURIComponent(conversationId)}/end`, {});
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: conversationListKey }),
        queryClient.invalidateQueries({ queryKey: threadKey(conversationId) }),
      ]);
    } catch { setError(t.endError); }
    finally { setActionPending(false); }
  }

  async function resumeConversation() {
    if (!conversationId || isBusy) return;
    setActionPending(true);
    setError('');
    try {
      await post(`/learning/tutor/conversations/${encodeURIComponent(conversationId)}/resume`, {});
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: conversationListKey }),
        queryClient.invalidateQueries({ queryKey: threadKey(conversationId) }),
      ]);
    } catch { setError(t.resumeError); }
    finally { setActionPending(false); }
  }

  async function deleteConversation() {
    if (!conversationId || isBusy || !window.confirm(t.deleteConfirm)) return;
    const nextActive = items.find((item) => item.id !== conversationId && item.status === 'active')?.id ?? '';
    setActionPending(true);
    setError('');
    try {
      await del(`/learning/tutor/conversations/${encodeURIComponent(conversationId)}`);
      queryClient.removeQueries({ queryKey: threadKey(conversationId) });
      setSelectedId(nextActive);
      await queryClient.invalidateQueries({ queryKey: conversationListKey });
    } catch { setError(t.deleteError); }
    finally { setActionPending(false); }
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!consent) { setError(t.consentRequired); return; }
    if (isBusy || ended || (!attachment && question.trim().length < 2)) return;
    setPending(true);
    setError('');
    const prompt = question.trim().length >= 2 ? question.trim() : t.attachmentPrompt;
    setSendingText(prompt);
    try {
      let id = conversationId;
      if (!id) {
        const created = await post<{ conversation: Conversation }>('/learning/tutor/conversations', {});
        id = created.conversation.id;
        setSelectedId(id);
      }
      const result = await post<{
        reply: string; conversationId: string; conversation: Conversation; messages: TutorMessage[];
      }>('/learning/tutor/question', {
        question: prompt,
        language,
        consent: true,
        conversationId: id,
        ...(attachment ? { [attachment.kind]: attachment.data } : {}),
      });
      setSendingText('');
      await queryClient.cancelQueries({ queryKey: threadKey(id) });
      queryClient.setQueryData<ThreadData>(threadKey(id), (previous) => {
        const messages = previous?.messages ?? [];
        const knownIds = new Set(messages.map((message) => message.id));
        return {
          conversation: result.conversation,
          messages: [...messages, ...result.messages.filter((message) => !knownIds.has(message.id))],
        };
      });
      setQuestion('');
      setAttachment(null);
      setVoiceMessage('');
      await queryClient.invalidateQueries({ queryKey: conversationListKey });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t.retry);
    } finally {
      setPending(false);
      setSendingText('');
    }
  }

  function onTextareaKeyDown(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      form.current?.requestSubmit();
    }
  }

  if (status.isLoading) return <div className="card card-pad learning-tutor-status" role="status">…</div>;
  if (status.isError || !status.data?.configured) return <Card className="card-pad learning-tutor-status"><AlertCircle size={18} /> {t.unavailable}</Card>;
  if (!status.data.entitled) return <Card className="card-pad learning-tutor-status"><ShieldCheck size={18} /> {t.paid}</Card>;

  return (
    <Card className="learning-tutor-shell">
      <header className="learning-tutor-header">
        <div className="learning-tutor-brand">
          <span className="learning-tutor-brand-icon"><Bot size={22} aria-hidden="true" /></span>
          <div><h2>{t.title}</h2><p>{t.subtitle}</p></div>
        </div>
        <div className="learning-tutor-header-actions">
          <span className="learning-tutor-live"><span /> {t.modelLabel}</span>
          <Button variant="primary" icon={Plus} size="sm" disabled={isBusy || conversations.isLoading} onClick={() => void startNewConversation()}>
            {t.newChat}
          </Button>
        </div>
      </header>

      <div className="learning-tutor-layout">
        <aside className="learning-tutor-sidebar" aria-label={t.conversations}>
          <div className="learning-tutor-sidebar-head"><span>{t.conversations}</span><span>{items.length}/{historyLimit}</span></div>
          {conversations.isLoading ? <p className="learning-tutor-muted">…</p> : conversations.isError ? (
            <div className="learning-tutor-error" role="alert">{t.historyError}</div>
          ) : items.length ? (
            <div className="learning-tutor-history">
              {items.map((item) => (
                <button key={item.id} type="button"
                  className={`learning-tutor-history-item${item.id === conversationId ? ' is-selected' : ''}`}
                  onClick={() => { if (item.id !== conversationId) { setSelectedId(item.id); setQuestion(''); setAttachment(null); setVoiceMessage(''); setError(''); } }} disabled={isBusy}>
                  <span className="learning-tutor-history-icon"><Bot size={15} /></span>
                  <span className="learning-tutor-history-copy"><strong>{item.title || t.newChatShort}</strong>
                    <small>{item.status === 'active' ? t.active : formatTime(item.updatedAt, language)} · {item.messageCount}</small></span>
                </button>
              ))}
            </div>
          ) : <p className="learning-tutor-muted">{t.emptyHistory}</p>}
          <p className="learning-tutor-sidebar-foot"><ShieldCheck size={14} /> {t.configured}</p>
        </aside>

        <section className="learning-tutor-chat" aria-label={t.title}>
          <div className="learning-tutor-chatbar">
            <div className="learning-tutor-chat-title">
              <strong>{selectedConversation?.title || t.welcome}</strong>
              <span>{selectedConversation ? (ended ? t.ended : t.active) : t.recent}</span>
            </div>
            <div className="learning-tutor-chat-actions">
              {selectedConversation && !ended && <Button variant="ghost" size="sm" disabled={isBusy} onClick={() => void endConversation()}>{t.end}</Button>}
              {selectedConversation && ended && <Button variant="secondary" size="sm" disabled={isBusy} onClick={() => void resumeConversation()}>{t.resume}</Button>}
              {selectedConversation && <button className="learning-tutor-icon-action danger" type="button" title={t.deleteTitle} aria-label={t.delete} disabled={isBusy} onClick={() => void deleteConversation()}><Trash2 size={16} /></button>}
            </div>
          </div>

          <div className="learning-tutor-messages" ref={scrollArea} aria-live="polite">
            {thread.isLoading && conversationId && <div className="learning-tutor-loading">…</div>}
            {thread.isError && conversationId && <p className="learning-tutor-error" role="alert">{t.historyError}</p>}
            {!messages.length && !sendingText && !thread.isLoading && (
              <section className="learning-tutor-welcome">
                <span className="learning-tutor-welcome-icon"><Bot size={27} /></span>
                <h3>{t.welcome}</h3>
                <p>{t.welcomeText}</p>
                {!ended && <div className="learning-tutor-suggestions">
                  {t.suggestions.map((suggestion) => <button type="button" key={suggestion.label}
                    onClick={() => { setQuestion(suggestion.prompt); composer.current?.focus(); }}>
                    <strong>{suggestion.label}</strong><span>{suggestion.prompt}</span>
                  </button>)}
                </div>}
              </section>
            )}
            {messages.map((message) => (
              <article key={message.id} className={`learning-tutor-message is-${message.role}`}>
                {message.role === 'assistant' && <span className="learning-tutor-avatar"><Bot size={16} /></span>}
                <div className="learning-tutor-message-body">
                  <div className="learning-tutor-message-meta"><strong>{message.role === 'assistant' ? t.title : t.you}</strong><time>{formatTime(message.createdAt, language)}</time></div>
                  <MessageContent content={message.content} markdown={message.role === 'assistant'} />
                </div>
              </article>
            ))}
            {sendingText && <>
              <article className="learning-tutor-message is-user"><div className="learning-tutor-message-body"><div className="learning-tutor-message-meta"><strong>{t.you}</strong></div><p>{sendingText}</p></div></article>
              {pending && <article className="learning-tutor-message is-assistant"><span className="learning-tutor-avatar"><Bot size={16} /></span><div className="learning-tutor-message-body learning-tutor-typing"><span /><span /><span /><small>{t.sending}</small></div></article>}
            </>}
            {voiceMessage && dictating && <p className="learning-tutor-voice-preview">{voiceMessage}</p>}
            {error && <p className="learning-tutor-error" role="alert"><AlertCircle size={15} /> {error}</p>}
            {ended && <p className="learning-tutor-ended-note"><Check size={15} /> {t.ended}. {t.endedNote}</p>}
          </div>

          {!ended ? (
            <form ref={form} className="learning-tutor-composer" onSubmit={(event) => void submit(event)}>
              <p className="learning-tutor-privacy"><ShieldCheck size={15} /> {t.privacy}</p>
              {attachment && <div className="learning-tutor-attachment">
                <img src={attachment.data} alt={t.photoReady} />
                <span>{t.photoReady}</span>
                <button type="button" onClick={() => setAttachment(null)} disabled={pending}>{t.remove}</button>
              </div>}
              {mediaError && <p className="learning-tutor-error" role="alert"><AlertCircle size={15} /> {t.voiceError}</p>}
              {(dictating || recording || preparing) && <p className="learning-tutor-voice-state" role="status">
                {dictating ? <><span className="learning-tutor-pulse" />{t.listening} <small>{t.browserSpeech}</small></> : recording ? <><span className="learning-tutor-pulse" />{t.recording}</> : t.transcribing}
              </p>}
              <div className="learning-tutor-input-frame">
                <label className="learning-tutor-file-button" title={t.photo}>
                  <ImagePlus size={18} /><span className="sr-only">{t.photo}</span>
                  <input type="file" accept="image/jpeg,image/png,image/webp" hidden disabled={isBusy || ended}
                    onChange={(event) => { void selectPhoto(event.target.files?.[0]); event.target.value = ''; }} />
                </label>
                {dictating || recording ? (
                  <button className="learning-tutor-voice-button is-recording" type="button" onClick={stopVoice} aria-label={t.stopVoice} title={t.stopVoice}><Square size={17} /></button>
                ) : (
                  <button className="learning-tutor-voice-button" type="button" disabled={isBusy || ended} onClick={startDictation} aria-label={speechCtor ? t.dictate : t.recordVoice} title={speechCtor ? t.dictate : t.recordVoice}><Mic size={18} /></button>
                )}
                <textarea ref={composer} className="learning-tutor-textarea" value={question} maxLength={1800}
                  aria-label={t.label} placeholder={t.placeholder} disabled={isBusy || ended}
                  onChange={(event) => setQuestion(event.target.value)} onKeyDown={onTextareaKeyDown} rows={2} />
                <Button className="learning-tutor-send" variant="primary" type="submit" icon={ArrowUp} aria-label={pending ? t.sending : t.send}
                  title={pending ? t.sending : t.send} disabled={!consent || isBusy || ended || (!attachment && question.trim().length < 2)}>
                  <span className="sr-only">{pending ? t.sending : t.send}</span>
                </Button>
              </div>
              <div className="learning-tutor-composer-foot">
                <label className="learning-tutor-consent"><input type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)} /> <span>{t.consent}</span></label>
                <span className="learning-tutor-send-hint">{t.sendHint}</span>
              </div>
            </form>
          ) : (
            <div className="learning-tutor-ended-actions"><span><Clock3 size={15} /> {t.ended}</span><Button variant="primary" icon={Plus} size="sm" onClick={() => void startNewConversation()} disabled={actionPending}>{t.newChat}</Button></div>
          )}
        </section>
      </div>
    </Card>
  );
}
