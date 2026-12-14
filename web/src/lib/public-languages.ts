/** Traductions locales de l'accueil. Les contenus d'écoles ne sont pas envoyés à un tiers. */
export type PublicLanguage = 'fr' | 'en' | 'sw' | 'ar' | 'pt';
export const PUBLIC_LANGUAGES: { id: PublicLanguage; label: string }[] = [
  { id: 'fr', label: 'Français' }, { id: 'en', label: 'English' },
  { id: 'pt', label: 'Português' }, { id: 'sw', label: 'Kiswahili' }, { id: 'ar', label: 'العربية' },
];
export const PUBLIC_COPY: Record<Exclude<PublicLanguage, 'fr'>, {
  notice: string; badge: string; eyebrow: string; title: string; accent: string; lead: string;
  primary: string; secondary: string; signin: string; trial: string; menuOpen: string; menuClose: string; nav: string[];
}> = {
  en: {
    notice: 'Translation in progress: some content remains in French.', badge: 'New', eyebrow: 'Schools & universities · 206 countries',
    title: 'Your school and university,', accent: 'managed in one place.',
    lead: 'Welcome to School Net Academy: students, faculties, degree programmes, timetables, library, attendance, payments and results — for primary, secondary and higher education.',
    primary: 'Create my account — 7 days free', secondary: 'View pricing', signin: 'Sign in', trial: 'Free trial', menuOpen: 'Open menu', menuClose: 'Close menu',
    nav: ['Home', 'Schools & universities', 'Features', 'Modules', 'Payments', 'Cards & SMS', 'Pricing', 'Partners', 'Contact'],
  },
  pt: {
    notice: 'Tradução em andamento: alguns conteúdos ainda estão em francês.', badge: 'Novo', eyebrow: 'Escolas e universidades · 206 países',
    title: 'A sua escola e universidade,', accent: 'geridas num só lugar.',
    lead: 'Bem-vindo à School Net Academy: alunos, faculdades, cursos, horários, biblioteca, presenças, pagamentos e resultados — para o ensino primário, secundário e superior.',
    primary: 'Criar a minha conta — 7 dias grátis', secondary: 'Ver preços', signin: 'Entrar', trial: 'Experiência gratuita', menuOpen: 'Abrir menu', menuClose: 'Fechar menu',
    nav: ['Início', 'Escolas e universidades', 'Funcionalidades', 'Módulos', 'Pagamentos', 'Cartões e SMS', 'Preços', 'Parceiros', 'Contacto'],
  },
  sw: {
    notice: 'Tafsiri inaendelea: baadhi ya maudhui bado yako kwa Kifaransa.', badge: 'Mpya', eyebrow: 'Shule na vyuo vikuu · nchi 206',
    title: 'Shule na chuo chako,', accent: 'vikisimamiwa sehemu moja.',
    lead: 'Karibu School Net Academy: wanafunzi, vitivo, programu za masomo, ratiba, maktaba, mahudhurio, malipo na matokeo — kwa elimu ya msingi, sekondari na elimu ya juu.',
    primary: 'Fungua akaunti — siku 7 bila malipo', secondary: 'Angalia bei', signin: 'Ingia', trial: 'Jaribio la bure', menuOpen: 'Fungua menyu', menuClose: 'Funga menyu',
    nav: ['Mwanzo', 'Shule na vyuo vikuu', 'Vipengele', 'Moduli', 'Malipo', 'Kadi na SMS', 'Bei', 'Washirika', 'Wasiliana nasi'],
  },
  ar: {
    notice: 'الترجمة قيد الإعداد: لا تزال بعض المحتويات باللغة الفرنسية.', badge: 'جديد', eyebrow: 'المدارس والجامعات · 206 دول',
    title: 'مدرستك وجامعتك،', accent: 'تدار من مكان واحد.',
    lead: 'مرحباً بكم في School Net Academy: الطلاب والكليات والبرامج الدراسية والجداول والمكتبة والحضور والمدفوعات والنتائج، للتعليم الابتدائي والثانوي والعالي.',
    primary: 'إنشاء حسابي — ٧ أيام مجاناً', secondary: 'عرض الأسعار', signin: 'تسجيل الدخول', trial: 'تجربة مجانية', menuOpen: 'فتح القائمة', menuClose: 'إغلاق القائمة',
    nav: ['الرئيسية', 'المدارس والجامعات', 'المزايا', 'الوحدات', 'المدفوعات', 'البطاقات والرسائل', 'الأسعار', 'الشركاء', 'اتصل بنا'],
  },
};
export function readPublicLanguage(): PublicLanguage {
  try { const value = localStorage.getItem('sna.publicLanguage'); return PUBLIC_LANGUAGES.some((x) => x.id === value) ? value as PublicLanguage : 'fr'; }
  catch { return 'fr'; }
}
