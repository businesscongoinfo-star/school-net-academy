# -*- coding: utf-8 -*-
"""
Sous-titres de la présentation vidéo dans les langues de l'accueil (en, pt, sw, ar).

Les traductions sont écrites phrase par phrase, dans le même ordre que les 62 phrases de
school-net-academy-presentation-fr.vtt. Les horodatages viennent de ce fichier français :
chaque phrase commence à la première réplique de son groupe et finit au début de la phrase
suivante. Une phrase de plus de 90 caractères est coupée en deux sous-titres.

La voix de la vidéo reste en français : seuls les sous-titres sont traduits.

Usage : python3 scripts/video/subtitles-i18n.py
"""
import os
import re

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))
SRC = os.path.join(ROOT, 'web', 'public', 'videos', 'school-net-academy-presentation-fr.vtt')
OUT_DIR = os.path.join(ROOT, 'web', 'public', 'videos')
MAX_CHARS = 90

EN = [
    "Enrolments, students, attendance, results, payments, exchanges with families…",
    "When information is scattered, following the institution becomes complicated.",
    "School Net Academy brings these activities together in one space, with access suited to each profile.",
    "Here is how to discover the platform and take your first steps, from creating the institution to daily follow-up.",
    "We start with the public website.",
    "It presents School Net Academy, its main modules and the useful information before you create an account.",
    "The navigation lets you see the features, the available payments, the prices and the contact options.",
    "The “Sign in” button opens an existing space; “Free trial” leads to creating a new institution.",
    "Texts and offers may change, so always check the information on the site before signing up.",
    "Creating an institution is guided in four steps.",
    "First, enter the institution's name and type — school, university or mixed structure.",
    "Then choose the country; the matching currency is suggested.",
    "Next, review the available offers and choose the start mode shown on screen.",
    "Finally, enter the name and e-mail address of the person in charge, plus the login details, then accept the conditions.",
    "Once registration is complete, the institution arrives in its own space.",
    "In production, it is ready to be filled in: demo data does not replace your real data.",
    "To come back, the authorised person signs in with their e-mail address and password.",
    "If two-step verification is enabled for the account, they also enter their code.",
    "The dashboard gives an overview suited to the signed-in role: indicators, recent activity, deadlines and shortcuts to everyday tasks.",
    "Global search helps you quickly find records and sections.",
    "Teachers, managers and families do not all see the same space: menus and permissions vary by profile.",
    "To begin, management sets up the basics: classes, students and staff.",
    "A student record gathers the information useful for their follow-up.",
    "Depending on the rights granted, management can complete records, assign classes and view the related history.",
    "If the institution already has a file, importing students by CSV lets you prepare the data and check the preview before saving.",
    "Duplicates or reported errors must be fixed before you confirm.",
    "Admission requests can also be reviewed and followed; when a file is accepted, the team can convert it into an enrolment.",
    "Each step must be checked by the person authorised to do it.",
    "Day to day, the timetable helps organise sessions by class or programme.",
    "The attendance module lets you record presence according to the institution's organisation, and distinguish present students, latecomers, absences and excused absences.",
    "School cards can include a QR code and a barcode to make lookup and attendance easier.",
    "Some NFC features require a compatible device and browser.",
    "Before using a card in public, check the information displayed: the public verification page confirms a card without exposing the sensitive data of the file.",
    "On the teaching side, results are followed by subject and by period.",
    "Entered marks let you view averages and, depending on the settings, prepare a printable report card.",
    "Authorised teachers can also run online courses: chapters, lessons, exercises, quizzes and resources.",
    "Content can stay in draft while it is prepared, then be published to the people concerned.",
    "Students access the content intended for their account from their student space.",
    "A teaching assistant may be presented if it is enabled and tested in the filmed institution.",
    "To stay in touch with families, the institution can publish announcements for the chosen audience and use messaging or support, depending on the features available.",
    "In their space, a parent finds only information about their children: results, communications and payment items available to their profile.",
    "E-mail, SMS or WhatsApp notifications appear only if the corresponding channel is configured.",
    "School SMS require a paid, active subscription and a working gateway; WhatsApp availability depends on its own configuration.",
    "Financial follow-up starts with the fees and payments recorded by the institution.",
    "Depending on the modules enabled, management can also prepare fee plans, create invoices and payment schedules, apply a discount or scholarship, record a partial payment, view a receipt and track the remaining balance.",
    "Advanced tools can include reminders and cash-desk tracking.",
    "An online payment is offered only if the provider is configured; the available methods depend on the country, the provider account and the actual activation of the service.",
    "A return page or a screenshot is not enough to confirm a payment: only the status verified by the system counts.",
    "If in doubt, the team must check the transaction before handing over a receipt or changing the file.",
    "School Net Academy can also meet the needs of higher education.",
    "A university can structure its faculties, programmes and teaching units, with the course and credit information its organisation needs.",
    "Other modules, such as the library, canteen or residences, can complete the space when offered and enabled.",
    "It is not necessary to use every tool: the institution chooses those that match its operation and offer.",
    "Reports help management track the institution's indicators.",
    "Exports and a backup may be available depending on the role.",
    "In the settings, the authorised team adjusts preferences and manages access.",
    "Privacy relies in particular on roles and on the separation of institutions: a parent sees only their children's data, and each staff member must receive the permissions needed for their task.",
    "The application adapts to mobile screens and can be installed as a web app on compatible devices; this does not mean every module works without a connection.",
    "The “/plateforme” space, when mentioned, is reserved for the service's administration team, not for ordinary school accounts.",
    "In short, School Net Academy supports the main stages of an institution's life: organising records, coordinating teams, following learning, managing exchanges and keeping a clear view of activities.",
    "Start by discovering the offers and modules that suit your structure, then create your space from the address shown on screen.",
    "School Net Academy: one shared space to move education forward, together.",
]

PT = [
    "Matrículas, alunos, presenças, resultados, pagamentos, contactos com as famílias…",
    "Quando a informação está dispersa, acompanhar a instituição torna-se complicado.",
    "A School Net Academy reúne estas atividades num só espaço, com acessos adaptados a cada perfil.",
    "Veja como descobrir a plataforma e dar os primeiros passos, da criação da instituição ao acompanhamento do dia a dia.",
    "Começamos pelo site público.",
    "Apresenta a School Net Academy, os seus principais módulos e as informações úteis antes de criar uma conta.",
    "A navegação permite consultar as funcionalidades, os pagamentos disponíveis, os preços e os meios de contacto.",
    "O botão « Entrar » abre um espaço existente; « Experiência gratuita » conduz à criação de uma nova instituição.",
    "Os textos e as ofertas podem mudar, por isso consulte sempre as informações do site antes de se inscrever.",
    "A criação é guiada em quatro passos.",
    "Indica-se primeiro o nome da instituição e o tipo — escola, universidade ou estrutura mista.",
    "Escolhe-se depois o país; a moeda correspondente é proposta.",
    "Em seguida, consultam-se as ofertas disponíveis e escolhe-se o modo de arranque apresentado no ecrã.",
    "Por fim, indicam-se o nome e o e-mail da pessoa responsável, bem como os dados de acesso, e aceitam-se as condições.",
    "Concluído o registo, a instituição chega ao seu próprio espaço.",
    "Em produção, está pronto para ser preenchido: os dados de demonstração não substituem os seus dados reais.",
    "Para voltar, a pessoa autorizada entra com o seu e-mail e palavra-passe.",
    "Se a dupla verificação estiver ativa na conta, introduz também o seu código.",
    "O painel oferece uma visão geral adaptada ao perfil com sessão iniciada: indicadores, atividade recente, prazos e atalhos para as tarefas do dia a dia.",
    "A pesquisa global ajuda a encontrar rapidamente processos e secções.",
    "Professores, responsáveis e famílias não veem todos o mesmo espaço: os menus e as autorizações variam conforme o perfil.",
    "Para começar, a direção organiza os elementos de base: turmas, alunos e equipa.",
    "Uma ficha de aluno reúne as informações úteis ao seu acompanhamento.",
    "Consoante os direitos concedidos, a direção pode completar os processos, atribuir turmas e consultar o histórico associado.",
    "Se a instituição já tiver um ficheiro, a importação de alunos por CSV permite preparar os dados e verificar a pré-visualização antes de guardar.",
    "Os duplicados ou os erros assinalados devem ser corrigidos antes de confirmar.",
    "Os pedidos de admissão também podem ser consultados e acompanhados; quando um processo é aceite, a equipa pode convertê-lo numa inscrição.",
    "Cada passo deve ser verificado pela pessoa autorizada para o efeito.",
    "No dia a dia, o horário ajuda a organizar as sessões por turma ou curso.",
    "O módulo de presenças permite registar a assiduidade segundo a organização da instituição e distinguir presentes, atrasos, faltas e faltas justificadas.",
    "Os cartões escolares podem incluir um código QR e um código de barras para facilitar a pesquisa e o registo de presenças.",
    "Algumas funcionalidades NFC exigem um equipamento e um navegador compatíveis.",
    "Antes de usar um cartão em público, verifique as informações apresentadas: a página de verificação pública confirma um cartão sem expor os dados sensíveis do processo.",
    "No plano pedagógico, os resultados acompanham-se por disciplina e por período.",
    "As notas introduzidas permitem consultar as médias e, consoante a configuração, preparar um boletim imprimível.",
    "Os professores autorizados podem também organizar cursos online: capítulos, lições, exercícios, questionários e recursos.",
    "Um conteúdo pode ficar em rascunho enquanto é preparado e depois ser publicado para as pessoas interessadas.",
    "Os alunos acedem aos conteúdos previstos para a sua conta a partir do espaço de estudante.",
    "Um assistente pedagógico pode ser apresentado, se estiver ativado e testado na instituição filmada.",
    "Para manter a ligação com as famílias, a instituição pode publicar anúncios para o público escolhido e usar a mensagem ou o apoio, consoante as funcionalidades disponíveis.",
    "No seu espaço, um encarregado de educação encontra apenas as informações sobre os seus filhos: resultados, comunicações e elementos de pagamento acessíveis ao seu perfil.",
    "As notificações por e-mail, SMS ou WhatsApp só aparecem se o canal correspondente estiver configurado.",
    "Os SMS ligados à escola exigem uma subscrição paga e ativa, bem como uma passarela operacional; a disponibilidade do WhatsApp depende da sua própria configuração.",
    "O acompanhamento financeiro começa pelas propinas e pagamentos registados pela instituição.",
    "Consoante os módulos ativados, a direção pode também preparar planos de propinas, criar faturas e planos de pagamento, aplicar um desconto ou uma bolsa, registar um pagamento parcial, consultar um recibo e acompanhar o saldo em falta.",
    "As ferramentas avançadas podem incluir lembretes e o acompanhamento da caixa.",
    "Um pagamento online só é oferecido se o prestador estiver configurado; os meios disponíveis dependem do país, da conta do prestador e da ativação efetiva do serviço.",
    "Uma página de retorno ou uma captura de ecrã não bastam para confirmar um pagamento: só o estado verificado pelo sistema faz fé.",
    "Em caso de dúvida, a equipa deve verificar a transação antes de entregar um recibo ou alterar o processo.",
    "A School Net Academy pode também responder às necessidades do ensino superior.",
    "Uma universidade pode estruturar as suas faculdades, cursos e unidades de ensino, com as informações de percurso e de créditos úteis à sua organização.",
    "Outros módulos, como a biblioteca, a cantina ou as residências, podem completar o espaço quando forem oferecidos e ativados.",
    "Não é necessário usar todas as ferramentas: a instituição escolhe as que correspondem ao seu funcionamento e à sua oferta.",
    "Os relatórios ajudam a direção a acompanhar os indicadores da instituição.",
    "Podem estar disponíveis exportações e uma cópia de segurança, consoante o perfil.",
    "Nas definições, a equipa autorizada ajusta as preferências e gere os acessos.",
    "A confidencialidade assenta sobretudo nos perfis e na separação das instituições: um encarregado de educação só consulta os dados dos seus filhos, e cada membro do pessoal deve receber as permissões necessárias à sua missão.",
    "A aplicação adapta-se aos ecrãs móveis e pode ser instalada como aplicação web nos dispositivos compatíveis; isso não significa que todos os módulos funcionem sem ligação.",
    "O espaço « /plateforme », quando mencionado, é reservado à equipa de administração do serviço, e não às contas comuns das escolas.",
    "Em resumo, a School Net Academy acompanha as principais etapas da vida de uma instituição: organizar os processos, coordenar as equipas, acompanhar as aprendizagens, gerir as trocas e manter uma visão clara das atividades.",
    "Comece por descobrir as ofertas e os módulos adequados à sua estrutura e, depois, crie o seu espaço a partir do endereço apresentado no ecrã.",
    "School Net Academy: um espaço comum para fazer avançar a educação, juntos.",
]

SW = [
    "Usajili, wanafunzi, mahudhurio, matokeo, malipo, mawasiliano na familia…",
    "Taarifa zikiwa zimetawanyika, kufuatilia taasisi kunakuwa ngumu.",
    "School Net Academy inakusanya shughuli hizi katika nafasi moja, yenye ruhusa zinazolingana na kila wasifu.",
    "Hivi ndivyo unavyoweza kugundua jukwaa na kuchukua hatua zako za kwanza, kuanzia kuunda taasisi hadi usimamizi wa kila siku.",
    "Tuanze na tovuti ya umma.",
    "Inatambulisha School Net Academy, moduli zake kuu na taarifa muhimu kabla ya kuunda akaunti.",
    "Urambazaji unakuwezesha kuona vipengele, malipo yanayopatikana, bei na njia za mawasiliano.",
    "Kitufe cha « Ingia » kinafungua nafasi iliyopo; « Jaribio la bure » kinakupeleka kwenye kuunda taasisi mpya.",
    "Maandishi na ofa vinaweza kubadilika, kwa hiyo angalia kila wakati taarifa zilizo kwenye tovuti kabla ya kujisajili.",
    "Uundaji wa taasisi unaongozwa kwa hatua nne.",
    "Kwanza, weka jina la taasisi na aina yake — shule, chuo kikuu au taasisi mchanganyiko.",
    "Kisha chagua nchi; sarafu inayolingana inapendekezwa.",
    "Kisha angalia ofa zilizopo na uchague njia ya kuanza iliyoonyeshwa kwenye skrini.",
    "Mwishowe, weka jina na barua pepe ya mtu anayehusika, pamoja na taarifa za kuingia, kisha kubali masharti.",
    "Usajili ukikamilika, taasisi inafika kwenye nafasi yake yenyewe.",
    "Katika uzalishaji, iko tayari kujazwa: data ya majaribio haichukui nafasi ya data yako halisi.",
    "Ili kurudi, mtu aliyeidhinishwa anaingia kwa barua pepe yake na nenosiri.",
    "Ikiwa uthibitishaji wa hatua mbili umewashwa kwa akaunti, pia anaweka msimbo wake.",
    "Dashibodi inatoa muhtasari unaolingana na jukumu lililoingia: viashiria, shughuli za hivi karibuni, tarehe za mwisho na njia za mkato za kazi za kila siku.",
    "Utafutaji wa jumla unakusaidia kupata haraka rekodi na sehemu.",
    "Walimu, viongozi na familia hawaoni nafasi moja: menyu na ruhusa zinatofautiana kulingana na wasifu.",
    "Kuanza, uongozi unapanga misingi: madarasa, wanafunzi na timu.",
    "Faili la mwanafunzi linakusanya taarifa muhimu kwa ufuatiliaji wake.",
    "Kulingana na haki zilizotolewa, uongozi unaweza kukamilisha faili, kugawa madarasa na kuona historia inayohusiana.",
    "Ikiwa taasisi tayari ina faili, kuingiza wanafunzi kwa CSV kunakuwezesha kuandaa data na kukagua onyesho kabla ya kuhifadhi.",
    "Marudio au makosa yaliyoripotiwa lazima yarekebishwe kabla ya kuthibitisha.",
    "Maombi ya udahili pia yanaweza kukaguliwa na kufuatiliwa; faili likikubaliwa, timu inaweza kulibadilisha kuwa usajili.",
    "Kila hatua lazima ikaguliwe na mtu aliyeidhinishwa kufanya hivyo.",
    "Katika matumizi ya kila siku, ratiba inasaidia kupanga vipindi kwa darasa au programu.",
    "Moduli ya mahudhurio inakuwezesha kurekodi uwepo kulingana na mpangilio wa taasisi na kutofautisha waliopo, wanaochelewa, wasiokuwepo na waliokuwa na ruhusa.",
    "Kadi za shule zinaweza kujumuisha msimbo wa QR na msimbo wa baa ili kurahisisha utafutaji na kurekodi mahudhurio.",
    "Baadhi ya vipengele vya NFC vinahitaji kifaa na kivinjari vinavyoendana.",
    "Kabla ya kutumia kadi hadharani, hakiki taarifa zinazoonyeshwa: ukurasa wa uthibitishaji wa umma unathibitisha kadi bila kufichua data nyeti ya faili.",
    "Kwa upande wa masomo, matokeo yanafuatiliwa kwa somo na kwa kipindi.",
    "Alama zilizoingizwa zinakuwezesha kuona wastani na, kulingana na mipangilio, kuandaa ripoti ya matokeo inayoweza kuchapishwa.",
    "Walimu walioidhinishwa wanaweza pia kuendesha kozi za mtandaoni: sura, masomo, mazoezi, maswali na rasilimali.",
    "Maudhui yanaweza kubaki kama rasimu wakati yanaandaliwa, kisha kuchapishwa kwa watu husika.",
    "Wanafunzi wanafikia maudhui yaliyokusudiwa kwa akaunti yao kutoka nafasi yao ya mwanafunzi.",
    "Msaidizi wa kufundishia anaweza kuwasilishwa ikiwa umewashwa na umejaribiwa katika taasisi iliyorekodiwa.",
    "Ili kuendelea kuwasiliana na familia, taasisi inaweza kuchapisha matangazo kwa hadhira iliyochaguliwa na kutumia ujumbe au msaada kulingana na vipengele vilivyopo.",
    "Katika nafasi yake, mzazi anapata taarifa za watoto wake pekee: matokeo, mawasiliano na vipengele vya malipo vinavyopatikana kwa wasifu wake.",
    "Arifa za barua pepe, SMS au WhatsApp huonyeshwa tu ikiwa njia husika imesanidiwa.",
    "SMS zinazohusiana na shule zinahitaji usajili uliolipwa na unaofanya kazi, pamoja na lango linalofanya kazi; upatikanaji wa WhatsApp unategemea mipangilio yake yenyewe.",
    "Ufuatiliaji wa fedha unaanza na ada na malipo yaliyorekodiwa na taasisi.",
    "Kulingana na moduli zilizowashwa, uongozi unaweza pia kuandaa mipango ya ada, kuunda ankara na ratiba za malipo, kutoa punguzo au udhamini, kurekodi malipo ya sehemu, kuona risiti na kufuatilia salio lililobaki.",
    "Zana za hali ya juu zinaweza kujumuisha vikumbusho na ufuatiliaji wa daftari la fedha.",
    "Malipo ya mtandaoni hutolewa tu ikiwa mtoa huduma amesanidiwa; njia zinazopatikana zinategemea nchi, akaunti ya mtoa huduma na kuwashwa halisi kwa huduma.",
    "Ukurasa wa kurudi au picha ya skrini haitoshi kuthibitisha malipo: hali iliyothibitishwa na mfumo pekee ndiyo inayoaminika.",
    "Ikiwa una shaka, timu lazima ikague muamala kabla ya kukabidhi risiti au kubadilisha faili.",
    "School Net Academy pia inaweza kukidhi mahitaji ya elimu ya juu.",
    "Chuo kikuu kinaweza kupanga vitivo, programu na vitengo vyake vya masomo, pamoja na taarifa za njia ya masomo na mikopo muhimu kwa mpangilio wake.",
    "Moduli nyingine, kama maktaba, mkahawa au makazi, zinaweza kukamilisha nafasi zinapotolewa na kuwashwa.",
    "Si lazima kutumia zana zote: taasisi huchagua zile zinazolingana na utendaji na ofa yake.",
    "Ripoti zinasaidia uongozi kufuatilia viashiria vya taasisi.",
    "Mauzo ya nje na nakala ya akiba vinaweza kupatikana kulingana na jukumu.",
    "Katika mipangilio, timu iliyoidhinishwa hurekebisha mapendeleo na kusimamia ruhusa.",
    "Faragha inategemea hasa majukumu na kutenganishwa kwa taasisi: mzazi anaona data ya watoto wake pekee, na kila mfanyakazi lazima apewe ruhusa zinazohitajika kwa kazi yake.",
    "Programu hujirekebisha kwa skrini za simu na inaweza kusakinishwa kama programu ya wavuti kwenye vifaa vinavyoendana; hii haimaanishi kwamba moduli zote hufanya kazi bila muunganisho.",
    "Nafasi ya « /plateforme », inapotajwa, imehifadhiwa kwa timu ya usimamizi wa huduma, si kwa akaunti za kawaida za shule.",
    "Kwa ufupi, School Net Academy inasaidia hatua kuu za maisha ya taasisi: kupanga faili, kuratibu timu, kufuatilia kujifunza, kusimamia mawasiliano na kudumisha mtazamo wazi wa shughuli.",
    "Anza kwa kugundua ofa na moduli zinazofaa muundo wako, kisha unda nafasi yako kutoka anwani iliyoonyeshwa kwenye skrini.",
    "School Net Academy: nafasi moja ya pamoja ya kuendeleza elimu, pamoja.",
]

AR = [
    "التسجيلات والتلاميذ والحضور والنتائج والمدفوعات والتواصل مع الأسر…",
    "عندما تتفرق المعلومات، تصبح متابعة المؤسسة معقدة.",
    "تجمع School Net Academy هذه الأنشطة في مساحة واحدة، مع صلاحيات تناسب كل ملف.",
    "إليك كيفية اكتشاف المنصة واتخاذ الخطوات الأولى، من إنشاء المؤسسة إلى المتابعة اليومية.",
    "نبدأ بالموقع العام.",
    "يقدّم الموقع School Net Academy وأهم وحداته والمعلومات المفيدة قبل إنشاء حساب.",
    "يتيح التصفح الاطلاع على الميزات والمدفوعات المتاحة والأسعار وطرق التواصل.",
    "يفتح زر « تسجيل الدخول » مساحة موجودة، بينما يقود زر « تجربة مجانية » إلى إنشاء مؤسسة جديدة.",
    "قد تتغير النصوص والعروض، لذا تحقق دائماً من المعلومات المعروضة على الموقع قبل التسجيل.",
    "يتم إنشاء المؤسسة عبر أربع خطوات.",
    "أولاً، أدخل اسم المؤسسة ونوعها: مدرسة أو جامعة أو هيكل مختلط.",
    "ثم اختر البلد، فتُقترح العملة المناسبة.",
    "بعد ذلك، اطلع على العروض المتاحة واختر وضع البداية المعروض على الشاشة.",
    "أخيراً، أدخل اسم المسؤول وبريده الإلكتروني وبيانات الدخول، ثم اقبل الشروط.",
    "بعد اكتمال التسجيل، تصل المؤسسة إلى مساحتها الخاصة.",
    "في مرحلة الإنتاج، تكون جاهزة للتعبئة: بيانات العرض التجريبي لا تحل محل بياناتك الحقيقية.",
    "للعودة، يدخل الشخص المخوَّل بريده الإلكتروني وكلمة المرور.",
    "وإذا كان التحقق بخطوتين مفعّلاً للحساب، يُدخل أيضاً الرمز الخاص به.",
    "تقدم لوحة القيادة نظرة عامة تناسب الدور المسجَّل: المؤشرات والنشاط الأخير والمواعيد واختصارات المهام اليومية.",
    "يساعد البحث الشامل على العثور بسرعة على الملفات والأقسام.",
    "لا يرى المعلمون والمسؤولون والأسر المساحة نفسها: تختلف القوائم والصلاحيات حسب الملف.",
    "للبدء، تنظّم الإدارة الأساسيات: الفصول والتلاميذ والفريق.",
    "يجمع ملف التلميذ المعلومات المفيدة لمتابعته.",
    "حسب الصلاحيات الممنوحة، يمكن للإدارة استكمال الملفات وتعيين الفصول والاطلاع على السجل المرتبط بها.",
    "إذا كان لدى المؤسسة ملف جاهز، يتيح استيراد التلاميذ بصيغة CSV تحضير البيانات والتحقق من المعاينة قبل الحفظ.",
    "يجب تصحيح التكرارات أو الأخطاء المبلَّغ عنها قبل التأكيد.",
    "يمكن أيضاً الاطلاع على طلبات القبول ومتابعتها؛ وعند قبول ملف، يمكن للفريق تحويله إلى تسجيل.",
    "ينبغي أن يتحقق الشخص المخوَّل من كل خطوة.",
    "في الاستخدام اليومي، يساعد الجدول الزمني على تنظيم الحصص حسب الفصل أو التخصص.",
    "تتيح وحدة الحضور تسجيل الحضور وفق تنظيم المؤسسة، والتمييز بين الحاضرين والمتأخرين والغائبين والغياب المبرر.",
    "يمكن أن تتضمن البطاقات المدرسية رمز QR وباركود لتسهيل البحث وتسجيل الحضور.",
    "تتطلب بعض ميزات NFC جهازاً ومتصفحاً متوافقين.",
    "قبل استخدام بطاقة أمام الآخرين، تحقق من المعلومات المعروضة: صفحة التحقق العامة تؤكد البطاقة دون كشف البيانات الحساسة للملف.",
    "في الجانب التربوي، تُتابع النتائج حسب المادة والفترة.",
    "تتيح الدرجات المسجلة الاطلاع على المعدلات، وحسب الإعداد، تحضير كشف نقاط قابل للطباعة.",
    "يمكن للمعلمين المخوَّلين أيضاً تنظيم دروس عبر الإنترنت: فصول ودروس وتمارين واختبارات وموارد.",
    "يمكن أن يبقى المحتوى مسودة أثناء إعداده، ثم يُنشر للأشخاص المعنيين.",
    "يصل الطلاب إلى المحتوى المخصص لحسابهم من مساحة الطالب.",
    "يمكن عرض مساعد بيداغوجي إذا كان مفعّلاً ومُختبراً في المؤسسة المصوَّرة.",
    "للحفاظ على التواصل مع الأسر، يمكن للمؤسسة نشر إعلانات موجهة للجمهور المختار، واستخدام الرسائل أو الدعم حسب الميزات المتاحة.",
    "في مساحته، يجد الولي معلومات أبنائه فقط: النتائج والمراسلات وعناصر الدفع المتاحة لملفه.",
    "لا تظهر إشعارات البريد الإلكتروني أو SMS أو WhatsApp إلا إذا كانت القناة المقابلة مُعدّة.",
    "تتطلب رسائل SMS المرتبطة بالمدرسة اشتراكاً مدفوعاً ونشطاً، إضافة إلى بوابة عاملة؛ ويتوقف توفر WhatsApp على إعداده الخاص.",
    "تبدأ المتابعة المالية بالرسوم والمدفوعات المسجلة لدى المؤسسة.",
    "حسب الوحدات المفعّلة، يمكن للإدارة أيضاً إعداد خطط الرسوم وإنشاء الفواتير وجداول الدفع، وتطبيق خصم أو منحة، وتسجيل دفعة جزئية، والاطلاع على الإيصال ومتابعة الرصيد المتبقي.",
    "قد تشمل الأدوات المتقدمة التذكيرات ومتابعة الصندوق.",
    "لا يُعرض الدفع الإلكتروني إلا إذا كان المزوّد مُعدّاً؛ وتتوقف الطرق المتاحة على البلد وحساب المزوّد والتفعيل الفعلي للخدمة.",
    "صفحة العودة أو لقطة الشاشة لا تكفيان لتأكيد الدفع: الحالة التي يتحقق منها النظام وحدها هي المعتمدة.",
    "عند الشك، يجب على الفريق التحقق من العملية قبل تسليم إيصال أو تعديل الملف.",
    "يمكن لـ School Net Academy أيضاً تلبية احتياجات التعليم العالي.",
    "يمكن للجامعة تنظيم كلياتها وتخصصاتها ووحداتها التدريسية، مع معلومات المسار والأرصدة المفيدة لتنظيمها.",
    "يمكن للوحدات الأخرى، كالمكتبة والمطعم والإقامات، أن تكمل المساحة عندما تُقدَّم وتُفعَّل.",
    "ليس من الضروري استخدام كل الأدوات: تختار المؤسسة ما يناسب طريقة عملها وعرضها.",
    "تساعد التقارير الإدارة على متابعة مؤشرات المؤسسة.",
    "قد تتوفر عمليات التصدير والنسخ الاحتياطية حسب الدور.",
    "في الإعدادات، يعدّل الفريق المخوَّل التفضيلات ويدير الصلاحيات.",
    "تعتمد الخصوصية بشكل خاص على الأدوار وفصل المؤسسات: لا يطلع الولي إلا على بيانات أبنائه، ويجب أن يحصل كل موظف على الصلاحيات اللازمة لمهمته.",
    "يتكيف التطبيق مع شاشات الهواتف ويمكن تثبيته كتطبيق ويب على الأجهزة المتوافقة؛ وهذا لا يعني أن كل الوحدات تعمل دون اتصال.",
    "مساحة « /plateforme »، حين تُذكر، مخصصة لفريق إدارة الخدمة، وليست لحسابات المدارس العادية.",
    "باختصار، تواكب School Net Academy المراحل الرئيسية في حياة المؤسسة: تنظيم الملفات، وتنسيق الفرق، ومتابعة التعلم، وإدارة التبادلات، والحفاظ على رؤية واضحة للأنشطة.",
    "ابدأ باكتشاف العروض والوحدات المناسبة لهيكلك، ثم أنشئ مساحتك من العنوان المعروض على الشاشة.",
    "School Net Academy: مساحة مشتركة لتطوير التعليم، معاً.",
]

LANGS = {'en': EN, 'pt': PT, 'sw': SW, 'ar': AR}


def parse_french():
    """Retourne les phrases françaises : (début, fin, texte) regroupées par ponctuation finale."""
    text = open(SRC, encoding='utf-8').read().strip()
    cues = []
    for block in text.split('\n\n')[1:]:
        lines = block.split('\n')
        start, end = [part.strip() for part in lines[0].split('-->')]
        cues.append((start, end, ' '.join(lines[1:])))
    sentences = []
    current = None
    for start, end, body in cues:
        if current is None:
            current = [start, end, body]
        else:
            current[1] = end
            current[2] += ' ' + body
        if re.search(r'[.!?…»]\s*$', body):
            sentences.append(current)
            current = None
    if current is not None:
        sentences.append(current)
    return sentences


def to_ms(stamp):
    hours, minutes, rest = stamp.split(':')
    seconds, millis = rest.split('.')
    return ((int(hours) * 60 + int(minutes)) * 60 + int(seconds)) * 1000 + int(millis)


def to_stamp(ms):
    hours, rem = divmod(ms, 3600000)
    minutes, rem = divmod(rem, 60000)
    seconds, millis = divmod(rem, 1000)
    return f'{hours:02d}:{minutes:02d}:{seconds:02d}.{millis:03d}'


def split_text(text):
    """Coupe une phrase trop longue au espace le plus proche du milieu."""
    if len(text) <= MAX_CHARS:
        return [text]
    middle = len(text) // 2
    candidates = [i for i, ch in enumerate(text) if ch == ' ']
    cut = min(candidates, key=lambda i: abs(i - middle))
    return [text[:cut].strip(), text[cut:].strip()]


def build_cues(sentences, translations):
    cues = []
    for index, (start, end, _) in enumerate(sentences):
        next_start = sentences[index + 1][0] if index + 1 < len(sentences) else end
        begin_ms, finish_ms = to_ms(start), to_ms(next_start)
        parts = split_text(translations[index])
        total = sum(len(p) for p in parts)
        cursor = begin_ms
        for n, part in enumerate(parts):
            share = (finish_ms - begin_ms) * len(part) // total
            stop = finish_ms if n == len(parts) - 1 else cursor + share
            cues.append((to_stamp(cursor), to_stamp(stop), part))
            cursor = stop
    return cues


def main():
    sentences = parse_french()
    for lang, lines in LANGS.items():
        if len(lines) != len(sentences):
            raise SystemExit(f'{lang} : {len(lines)} phrases, {len(sentences)} attendues')
    for lang, lines in LANGS.items():
        cues = build_cues(sentences, lines)
        out = ['WEBVTT', '']
        for index, (start, stop, text) in enumerate(cues, start=1):
            out.append(str(index))
            out.append(f'{start} --> {stop}')
            out.append(text)
            out.append('')
        path = os.path.join(OUT_DIR, f'school-net-academy-presentation-{lang}.vtt')
        with open(path, 'w', encoding='utf-8') as handle:
            handle.write('\n'.join(out))
        print(f'{lang}: {path} ({len(cues)} sous-titres)')


if __name__ == '__main__':
    main()
