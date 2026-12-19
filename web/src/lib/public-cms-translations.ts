import type { PublicLanguage } from './public-languages';

type Localized = Record<Exclude<PublicLanguage, 'fr'>, string>;

/**
 * Traductions vérifiées des textes publics actuellement publiés dans le CMS.
 * Une correspondance exacte est obligatoire : si l'administrateur modifie un
 * texte, la nouvelle version s'affiche telle quelle au lieu d'une traduction
 * devenue fausse. Aucune donnée n'est envoyée à un service de traduction.
 */
const PUBLIC_CMS_COPY: Record<string, Localized> = {
  'NOUVEAU |': {
    en: 'NEW |', sw: 'MPYA |', ar: 'جديد |', pt: 'NOVO |',
  },
  'Université ou institut ?': {
    en: 'University or institute?', sw: 'Chuo kikuu au taasisi?', ar: 'جامعة أم معهد؟', pt: 'Universidade ou instituto?',
  },
  'Contactez le support pour ouvrir votre compte. Les comptes universitaires sont activés manuellement.': {
    en: 'Contact support to open your account. University accounts are activated manually.',
    sw: 'Wasiliana na usaidizi ili kufungua akaunti yako. Akaunti za vyuo vikuu huwashwa kwa mikono.',
    ar: 'تواصل مع الدعم لفتح حسابك. تُفعّل حسابات الجامعات يدوياً.',
    pt: 'Contacte o suporte para abrir a sua conta. As contas universitárias são ativadas manualmente.',
  },
  'Contactez le support pour ouvrir votre compte. Les comptes universitaires sont activés manuellement et ne sont pas proposés au paiement public.': {
    en: 'Contact support to open your account. University accounts are activated manually and are not offered for public payment.',
    sw: 'Wasiliana na usaidizi ili kufungua akaunti yako. Akaunti za vyuo vikuu huwashwa kwa mikono na hazilipwi kupitia malipo ya umma.',
    ar: 'تواصل مع الدعم لفتح حسابك. تُفعّل حسابات الجامعات يدوياً ولا تُتاح للدفع العام.',
    pt: 'Contacte o suporte para abrir a sua conta. As contas universitárias são ativadas manualmente e não estão disponíveis para pagamento público.',
  },
  'Contacter le support': {
    en: 'Contact support', sw: 'Wasiliana na usaidizi', ar: 'تواصل مع الدعم', pt: 'Contactar o suporte',
  },
  'ÉCOLES & UNIVERSITÉS – 206 PAYS': {
    en: 'SCHOOLS & UNIVERSITIES – 206 COUNTRIES',
    sw: 'SHULE NA VYUO VIKUU – NCHI 206',
    ar: 'المدارس والجامعات – ٢٠٦ دول',
    pt: 'ESCOLAS E UNIVERSIDADES – 206 PAÍSES',
  },
  "Bienvenue sur School Net Academy, la plateforme intelligente qui simplifie et modernise la gestion des établissements scolaires et universitaires.\n\nÉlèves, étudiants, facultés, emplois du temps, bibliothèque, présences, paiements et résultats : retrouvez tous vos outils de gestion dans un espace unique, accessible partout et à tout moment.\n\nPour le primaire, le secondaire et l'enseignement supérieur.": {
    en: 'Welcome to School Net Academy, the intelligent platform that simplifies and modernises school and university management.\n\nStudents, faculties, timetables, library, attendance, payments and results: find all your management tools in one place, accessible anywhere and at any time.\n\nFor primary, secondary and higher education.',
    sw: 'Karibu School Net Academy, jukwaa mahiri linalorahisisha na kuboresha usimamizi wa shule na vyuo vikuu.\n\nWanafunzi, vitivo, ratiba, maktaba, mahudhurio, malipo na matokeo: pata zana zako zote za usimamizi katika sehemu moja, popote na wakati wowote.\n\nKwa elimu ya msingi, sekondari na elimu ya juu.',
    ar: 'مرحباً بكم في School Net Academy، المنصة الذكية التي تبسّط إدارة المدارس والجامعات وتحدّثها.\n\nالطلاب والكليات والجداول والمكتبة والحضور والمدفوعات والنتائج: جميع أدوات الإدارة في مكان واحد يمكن الوصول إليه من أي مكان وفي أي وقت.\n\nللتعليم الابتدائي والثانوي والعالي.',
    pt: 'Bem-vindo à School Net Academy, a plataforma inteligente que simplifica e moderniza a gestão de escolas e universidades.\n\nAlunos, estudantes, faculdades, horários, biblioteca, presenças, pagamentos e resultados: encontre todas as ferramentas de gestão num único espaço, acessível em qualquer lugar e a qualquer momento.\n\nPara o ensino primário, secundário e superior.',
  },
  "Créez votre établissement en 3 minutes — 7 jours d'essai gratuit, sans carte bancaire. Trois profils de démonstration restent disponibles pour explorer immédiatement.": {
    en: 'Create your institution in 3 minutes — 7 days free, with no bank card. Three demo profiles remain available to explore immediately.',
    sw: 'Unda taasisi yako kwa dakika 3 — jaribio la siku 7 bila malipo na bila kadi ya benki. Wasifu tatu za majaribio zinapatikana kwa uchunguzi wa mara moja.',
    ar: 'أنشئ مؤسستك في ٣ دقائق — تجربة مجانية لمدة ٧ أيام دون بطاقة بنكية. تتوفر ثلاثة ملفات تجريبية للاستكشاف فوراً.',
    pt: 'Crie a sua instituição em 3 minutos — 7 dias grátis, sem cartão bancário. Continuam disponíveis três perfis de demonstração para explorar de imediato.',
  },
  'Une plate-forme de gestion des officine': {
    en: 'A pharmacy management platform',
    sw: 'Jukwaa la usimamizi wa maduka ya dawa',
    ar: 'منصة لإدارة الصيدليات',
    pt: 'Uma plataforma de gestão de farmácias',
  },
  "Une plate-forme D'envoi d'argent et création de carte visa virtuelle": {
    en: 'A platform for sending money and creating virtual Visa cards',
    sw: 'Jukwaa la kutuma pesa na kutengeneza kadi pepe za Visa',
    ar: 'منصة لإرسال الأموال وإنشاء بطاقات Visa افتراضية',
    pt: 'Uma plataforma para enviar dinheiro e criar cartões Visa virtuais',
  },
};

export function translatePublicCms(value: string, language: PublicLanguage): string {
  if (language === 'fr') return value;
  return PUBLIC_CMS_COPY[value.trim()]?.[language] ?? value;
}
