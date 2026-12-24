# -*- coding: utf-8 -*-
"""
Contenu du guide de présentation de School Net Academy, dans les 5 langues de l'accueil.

Règle : ne décrire que des fonctions réellement présentes dans l'application. Les services
externes (Mobile Money, SMS, e-mail, cartes NFC) dépendent de leur activation par établissement :
le guide le dit toujours.

Chaque chapitre contient une liste de blocs :
  ("p", texte)                 paragraphe
  ("h", titre)                 sous-titre
  ("cards", [(titre, texte)])  cartes en deux colonnes
  ("list", [texte, ...])       liste à puces
  ("note", texte)              encadré
"""

GUIDE = {
    "fr": {
        "file": "guide-school-net-academy.pdf",
        "dir": "ltr",
        "ui": {
            "label": "GUIDE DE PRÉSENTATION",
            "footer": "School Net Academy · Guide pratique",
            "site": "school-net-academy.onrender.com",
        },
        "cover": {
            "title1": "Une communauté éducative,",
            "title2": "un espace pour avancer.",
            "lead": "Découvrez comment organiser, suivre et accompagner la vie de votre école ou de votre université, de la première demande d’inscription aux résultats.",
            "audience": "Guide pratique pour les directions, les secrétariats, les enseignants, les familles et les étudiants.",
        },
        "chapters": [
            {
                "eyebrow": "01 — Découvrir",
                "title": "Une plateforme pour votre établissement",
                "blocks": [
                    ("p", "School Net Academy réunit la gestion scolaire et universitaire dans un espace en ligne. Chaque personne accède aux fonctions prévues pour son rôle, et chaque établissement configure son organisation."),
                    ("cards", [
                        ("Direction et administration", "Centralisez les dossiers, suivez l’activité, consultez les indicateurs de pilotage et les rapports."),
                        ("Secrétariat", "Traitez les demandes d’inscription, tenez les dossiers élèves et étudiants, encaissez les frais et délivrez les reçus."),
                        ("Enseignants", "Consultez vos classes et vos emplois du temps, enregistrez les présences et les notes, publiez vos cours."),
                        ("Familles", "Suivez la scolarité de vos enfants, leurs présences, leurs résultats et leurs paiements depuis votre espace. Vous ne voyez que vos enfants."),
                        ("Étudiants", "Accédez à votre parcours, à vos cours, à vos notes et à vos échéances, dans l’espace prévu pour l’enseignement supérieur."),
                        ("Écoles et universités", "Organisez classes, facultés, filières, unités d’enseignement (LMD), crédits et soutenances dans le même espace."),
                    ]),
                    ("h", "Pourquoi choisir School Net Academy"),
                    ("list", [
                        "Moins de ressaisies : une fiche élève sert à l’inscription, aux présences, aux notes, aux paiements et aux cartes.",
                        "Des familles informées : inscriptions, paiements et absences peuvent déclencher une notification dans l’application et, si activé, un SMS.",
                        "Des finances lisibles : frais par classe, échéanciers, paiements partiels, reçus numérotés sans trou et caisse journalière.",
                        "Une seule plateforme pour l’école et l’université, avec des accès adaptés à chaque rôle.",
                        "Des données protégées : sauvegardes régulières, journal d’audit horodaté et export de vos données à tout moment.",
                        "Pensée pour l’Afrique : tarifs affichés en FCFA, conversion selon la devise de votre pays, moyens de paiement mobiles selon le pays.",
                    ]),
                ],
            },
            {
                "eyebrow": "02 — Organiser",
                "title": "De l’inscription au quotidien",
                "blocks": [
                    ("cards", [
                        ("Admissions", "Recevez les demandes, examinez les dossiers, suivez chaque décision et convertissez un candidat accepté en élève inscrit. La création du matricule, de la fiche et des frais d’inscription peut être automatique."),
                        ("Élèves, classes et équipes", "Gérez les fiches, le tuteur, les classes, les effectifs et les enseignants. Un matricule unique est attribué à chaque élève."),
                        ("Présences et emplois du temps", "Préparez les séances par classe, par salle ou par amphithéâtre, puis pointez présences, retards et absences en quelques clics."),
                        ("Notes, moyennes et bulletins", "Saisissez les notes par trimestre, calculez les moyennes pondérées et préparez les bulletins. Les règles d’appréciation peuvent être adaptées à votre pays."),
                        ("Cours en ligne", "Publiez supports, exercices et quiz. Les élèves les retrouvent dans leur espace personnel, en brouillon ou publiés."),
                        ("Bibliothèque", "Catalogue, exemplaires disponibles, prêts, retours et retards de restitution."),
                    ]),
                    ("h", "Enseignement supérieur"),
                    ("p", "Pour les universités et instituts, structurez facultés, filières Licence, Master ou Doctorat, unités d’enseignement avec leurs crédits et volumes horaires, amphithéâtres, soutenances et affectations d’enseignants. Les comptes universitaires sont activés avec le support."),
                ],
            },
            {
                "eyebrow": "03 — Suivre",
                "title": "Finances, communication et cartes",
                "blocks": [
                    ("h", "Frais scolaires et reçus"),
                    ("list", [
                        "Définissez les frais de chaque classe ou niveau ; l’échéancier se génère automatiquement (inscription, tranches, cantine, transport).",
                        "Un paiement partiel est accepté ; un montant supérieur au solde est refusé.",
                        "Chaque encaissement produit un reçu numéroté en séquence (par exemple REC-2026-000001) et une facture (FAC-2026-0001).",
                        "Remises et bourses sont réparties au prorata des échéances.",
                        "La caisse journalière enregistre le fonds de caisse, le comptage, l’écart et permet un export CSV.",
                    ]),
                    ("h", "Mobile Money et autres moyens"),
                    ("p", "Selon le pays, l’établissement et le prestataire activé, les paiements en ligne peuvent passer par Mobile Money. Les espèces, chèques et virements restent suivis dans la plateforme. Les frais du prestataire dépendent de ses conditions ; un paiement n’est confirmé qu’après vérification."),
                    ("h", "Communication avec les familles"),
                    ("p", "Publiez des annonces ciblées pour les parents, les enseignants ou les élèves. Les notifications dans l’application et les SMS dépendent de la configuration de l’établissement et des prestataires activés."),
                    ("h", "Cartes scolaires"),
                    ("p", "Chaque élève peut recevoir une carte avec QR code, code-barres et, selon l’équipement, un badge NFC. Le scan permet de signer une présence. Les cartes des enseignants et des membres de l’équipe sont gérées de la même façon."),
                ],
            },
            {
                "eyebrow": "04 — Protéger",
                "title": "Sécurité, rôles et données",
                "blocks": [
                    ("cards", [
                        ("Des rôles séparés", "Chaque compte ne voit que ce que son rôle autorise. Un parent ne voit que ses enfants ; un enseignant ne voit que ses classes."),
                        ("Un journal d’audit", "Les actions sensibles sont horodatées, avec leur auteur, leur adresse IP et les valeurs avant et après modification."),
                        ("Des sauvegardes", "Des copies de sauvegarde sont conservées pour restaurer vos données en cas d’erreur."),
                        ("Vos données exportables", "Vous pouvez exporter vos données (listes, fiches, reçus) pour les conserver ou les transmettre à une autorité."),
                    ]),
                    ("note", "Protégez vos identifiants, n’accordez que les accès nécessaires et vérifiez les informations avant de les partager. Consultez les conditions d’utilisation et la politique de confidentialité publiées sur le site."),
                ],
            },
            {
                "eyebrow": "05 — Démarrer",
                "title": "Les premières étapes",
                "blocks": [
                    ("cards", [
                        ("01 · Créer l’espace", "Inscrivez votre établissement, choisissez votre pays et votre offre. L’essai gratuit dure 7 jours, sans carte bancaire."),
                        ("02 · Organiser", "Ajoutez les classes, les enseignants et les élèves, puis vérifiez les informations."),
                        ("03 · Inviter", "Créez les accès de votre équipe et ceux des familles. Les identifiants sont envoyés par e-mail ou SMS selon la configuration."),
                        ("04 · Suivre", "Utilisez les modules adaptés à votre organisation et vérifiez régulièrement les données."),
                    ]),
                    ("p", "Des profils de démonstration restent disponibles pour explorer la plateforme avant de créer votre établissement."),
                ],
            },
            {
                "eyebrow": "06 — Assistance",
                "title": "Tarifs, disponibilité et contact",
                "blocks": [
                    ("p", "Les offres, tarifs et conditions publiés sur le site font foi. La disponibilité des fonctions et des paiements varie selon l’offre, le pays et les services activés."),
                    ("list", [
                        "Découvrir la plateforme : school-net-academy.onrender.com",
                        "Nous écrire : utilisez les coordonnées publiées sur le site.",
                    ]),
                    ("note", "Ce guide est une présentation générale, non un contrat. Pour les conditions applicables et les tarifs à jour, consultez le site et contactez notre équipe."),
                ],
            },
        ],
    },
    "en": {
        "file": "guide-school-net-academy-en.pdf",
        "dir": "ltr",
        "ui": {
            "label": "PRESENTATION GUIDE",
            "footer": "School Net Academy · Practical guide",
            "site": "school-net-academy.onrender.com",
        },
        "cover": {
            "title1": "An educational community,",
            "title2": "one place to move forward.",
            "lead": "Find out how to organise, follow and support the life of your school or university, from the first application to the results.",
            "audience": "A practical guide for leadership teams, administrative staff, teachers, families and students.",
        },
        "chapters": [
            {
                "eyebrow": "01 — Discover",
                "title": "One platform for your institution",
                "blocks": [
                    ("p", "School Net Academy brings school and university management together in one online space. Each person sees what their role allows, and each institution sets up its own organisation."),
                    ("cards", [
                        ("Leadership and administration", "Centralise records, follow activity, and use indicators and reports to steer the institution."),
                        ("Administrative office", "Handle applications, keep student files, collect fees and issue receipts."),
                        ("Teachers", "See your classes and timetables, record attendance and marks, publish course material."),
                        ("Families", "Follow your children's attendance, results and payments from your space. You only see your own children."),
                        ("Students", "Access your course path, courses, marks and deadlines in the higher-education space."),
                        ("Schools and universities", "Organise classes, faculties, programmes, teaching units (LMD), credits and defences in one space."),
                    ]),
                    ("h", "Why choose School Net Academy"),
                    ("list", [
                        "Less re-typing: one student record serves admission, attendance, marks, payments and cards.",
                        "Informed families: registrations, payments and absences can trigger an in-app notification and, if enabled, an SMS.",
                        "Clear finances: fees per class, payment schedules, partial payments, numbered receipts with no gaps, and a daily cash register.",
                        "One platform for school and university, with access adapted to each role.",
                        "Protected data: regular backups, a time-stamped audit log and data export at any time.",
                        "Built for Africa: prices shown in FCFA, converted to your country's currency, mobile payment options depending on the country.",
                    ]),
                ],
            },
            {
                "eyebrow": "02 — Organise",
                "title": "From enrolment to daily life",
                "blocks": [
                    ("cards", [
                        ("Admissions", "Receive applications, review files, track each decision and convert an accepted applicant into an enrolled student. Registration number, file and enrolment fees can be created automatically."),
                        ("Students, classes and teams", "Manage records, guardians, classes, headcounts and teachers. Each student receives a unique registration number."),
                        ("Attendance and timetables", "Prepare sessions by class, room or lecture hall, then record attendance, lateness and absences in a few clicks."),
                        ("Marks, averages and report cards", "Enter marks by term, calculate weighted averages and prepare report cards. Grading rules can be adapted to your country."),
                        ("Online courses", "Publish materials, exercises and quizzes. Students find them in their personal space, as drafts or published."),
                        ("Library", "Catalogue, available copies, loans, returns and overdue reminders."),
                    ]),
                    ("h", "Higher education"),
                    ("p", "For universities and institutes, structure faculties, Licence, Master or Doctorate programmes, teaching units with their credits and hours, lecture halls, defences and teacher assignments. University accounts are activated with support."),
                ],
            },
            {
                "eyebrow": "03 — Follow",
                "title": "Finances, communication and cards",
                "blocks": [
                    ("h", "School fees and receipts"),
                    ("list", [
                        "Set fees for each class or level; the payment schedule is generated automatically (registration, instalments, canteen, transport).",
                        "Partial payments are accepted; an amount above the balance is refused.",
                        "Each payment produces a numbered receipt in sequence (for example REC-2026-000001) and an invoice (FAC-2026-0001).",
                        "Discounts and scholarships are spread pro rata across the due dates.",
                        "The daily cash register records the opening float, the count and any difference, with a CSV export.",
                    ]),
                    ("h", "Mobile Money and other methods"),
                    ("p", "Depending on the country, the institution and the activated provider, online payments can go through Mobile Money. Cash, cheques and bank transfers remain tracked in the platform. Provider fees follow its terms; a payment is confirmed only after verification."),
                    ("h", "Communication with families"),
                    ("p", "Publish targeted announcements for parents, teachers or students. In-app notifications and SMS depend on the institution's settings and the providers activated."),
                    ("h", "School cards"),
                    ("p", "Each student can receive a card with a QR code, a barcode and, depending on the equipment, an NFC badge. A scan records attendance. Teacher and staff cards are managed the same way."),
                ],
            },
            {
                "eyebrow": "04 — Protect",
                "title": "Security, roles and data",
                "blocks": [
                    ("cards", [
                        ("Separate roles", "Each account sees only what its role allows. A parent sees only their children; a teacher sees only their classes."),
                        ("An audit log", "Sensitive actions are time-stamped with their author, IP address and the values before and after the change."),
                        ("Backups", "Backup copies are kept so that your data can be restored after an error."),
                        ("Exportable data", "Export your data (lists, records, receipts) to keep it or share it with an authority."),
                    ]),
                    ("note", "Protect your credentials, grant only the access needed and check information before sharing it. Read the terms of use and the privacy policy published on the site."),
                ],
            },
            {
                "eyebrow": "05 — Start",
                "title": "First steps",
                "blocks": [
                    ("cards", [
                        ("01 · Create your space", "Register your institution, choose your country and plan. The free trial lasts 7 days, with no bank card."),
                        ("02 · Organise", "Add classes, teachers and students, then check the information."),
                        ("03 · Invite", "Create access for your team and for families. Credentials are sent by e-mail or SMS depending on the settings."),
                        ("04 · Follow", "Use the modules that fit your organisation and check the data regularly."),
                    ]),
                    ("p", "Demonstration profiles remain available to explore the platform before you create your institution."),
                ],
            },
            {
                "eyebrow": "06 — Support",
                "title": "Pricing, availability and contact",
                "blocks": [
                    ("p", "The plans, prices and conditions published on the website prevail. The availability of features and payments depends on the plan, the country and the services activated."),
                    ("list", [
                        "Discover the platform: school-net-academy.onrender.com",
                        "Write to us: use the contact details published on the website.",
                    ]),
                    ("note", "This guide is a general presentation, not a contract. For the applicable terms and current prices, see the website and contact our team."),
                ],
            },
        ],
    },
    "pt": {
        "file": "guide-school-net-academy-pt.pdf",
        "dir": "ltr",
        "ui": {
            "label": "GUIA DE APRESENTAÇÃO",
            "footer": "School Net Academy · Guia prático",
            "site": "school-net-academy.onrender.com",
        },
        "cover": {
            "title1": "Uma comunidade educativa,",
            "title2": "um espaço para avançar.",
            "lead": "Descubra como organizar, acompanhar e apoiar a vida da sua escola ou universidade, desde o primeiro pedido de inscrição até aos resultados.",
            "audience": "Guia prático para direções, secretarias, professores, famílias e estudantes.",
        },
        "chapters": [
            {
                "eyebrow": "01 — Descobrir",
                "title": "Uma plataforma para a sua instituição",
                "blocks": [
                    ("p", "A School Net Academy reúne a gestão escolar e universitária num só espaço online. Cada pessoa acede às funções previstas para o seu papel, e cada instituição configura a sua organização."),
                    ("cards", [
                        ("Direção e administração", "Centralize os processos, acompanhe a atividade e consulte indicadores e relatórios para orientar a instituição."),
                        ("Secretaria", "Trate os pedidos de inscrição, mantenha os processos de alunos e estudantes, cobre as propinas e emita os recibos."),
                        ("Professores", "Consulte as suas turmas e horários, registe presenças e notas, publique materiais de curso."),
                        ("Famílias", "Acompanhe a escolaridade dos seus filhos, presenças, resultados e pagamentos. Só vê os seus filhos."),
                        ("Estudantes", "Aceda ao seu percurso, cursos, notas e prazos no espaço do ensino superior."),
                        ("Escolas e universidades", "Organize turmas, faculdades, cursos, unidades de ensino (LMD), créditos e defesas no mesmo espaço."),
                    ]),
                    ("h", "Porque escolher a School Net Academy"),
                    ("list", [
                        "Menos reintrodução de dados: uma ficha de aluno serve a inscrição, as presenças, as notas, os pagamentos e os cartões.",
                        "Famílias informadas: inscrições, pagamentos e faltas podem gerar uma notificação na aplicação e, se ativado, um SMS.",
                        "Finanças claras: propinas por turma, planos de pagamento, pagamentos parciais, recibos numerados sem falhas e caixa diária.",
                        "Uma só plataforma para a escola e a universidade, com acessos adaptados a cada papel.",
                        "Dados protegidos: cópias de segurança regulares, registo de auditoria com data e hora e exportação dos dados a qualquer momento.",
                        "Pensada para África: preços em FCFA, conversão para a moeda do seu país e meios de pagamento móveis conforme o país.",
                    ]),
                ],
            },
            {
                "eyebrow": "02 — Organizar",
                "title": "Da inscrição ao dia a dia",
                "blocks": [
                    ("cards", [
                        ("Admissões", "Receba os pedidos, analise os processos, acompanhe cada decisão e converta um candidato aceite em aluno inscrito. O número de matrícula, a ficha e as propinas de inscrição podem ser criados automaticamente."),
                        ("Alunos, turmas e equipas", "Gira fichas, encarregados de educação, turmas, efetivos e professores. Cada aluno recebe um número de matrícula único."),
                        ("Presenças e horários", "Prepare as sessões por turma, sala ou anfiteatro e registe presenças, atrasos e faltas em poucos cliques."),
                        ("Notas, médias e boletins", "Introduza as notas por trimestre, calcule médias ponderadas e prepare os boletins. As regras de avaliação podem ser adaptadas ao seu país."),
                        ("Cursos online", "Publique materiais, exercícios e questionários. Os alunos encontram-nos no seu espaço pessoal, em rascunho ou publicados."),
                        ("Biblioteca", "Catálogo, exemplares disponíveis, empréstimos, devoluções e atrasos."),
                    ]),
                    ("h", "Ensino superior"),
                    ("p", "Para universidades e institutos, estruture faculdades, cursos de Licenciatura, Mestrado ou Doutoramento, unidades de ensino com créditos e horas, anfiteatros, defesas e afetação de professores. As contas universitárias são ativadas com o apoio da equipa."),
                ],
            },
            {
                "eyebrow": "03 — Acompanhar",
                "title": "Finanças, comunicação e cartões",
                "blocks": [
                    ("h", "Propinas e recibos"),
                    ("list", [
                        "Defina as propinas de cada turma ou nível; o plano de pagamento é gerado automaticamente (inscrição, prestações, cantina, transporte).",
                        "Os pagamentos parciais são aceites; um montante superior ao saldo é recusado.",
                        "Cada pagamento gera um recibo numerado em sequência (por exemplo REC-2026-000001) e uma fatura (FAC-2026-0001).",
                        "Descontos e bolsas são repartidos proporcionalmente pelos prazos.",
                        "A caixa diária regista o fundo de caixa, a contagem e a eventual diferença, com exportação CSV.",
                    ]),
                    ("h", "Mobile Money e outros meios"),
                    ("p", "Conforme o país, a instituição e o prestador ativado, os pagamentos online podem passar pelo Mobile Money. Numerário, cheques e transferências continuam registados na plataforma. As taxas do prestador seguem as suas condições; um pagamento só é confirmado após verificação."),
                    ("h", "Comunicação com as famílias"),
                    ("p", "Publique comunicados dirigidos aos pais, professores ou alunos. As notificações na aplicação e os SMS dependem da configuração da instituição e dos prestadores ativados."),
                    ("h", "Cartões escolares"),
                    ("p", "Cada aluno pode receber um cartão com código QR, código de barras e, conforme o equipamento, um cartão NFC. A leitura regista a presença. Os cartões dos professores e da equipa são geridos da mesma forma."),
                ],
            },
            {
                "eyebrow": "04 — Proteger",
                "title": "Segurança, papéis e dados",
                "blocks": [
                    ("cards", [
                        ("Papéis separados", "Cada conta vê apenas o que o seu papel permite. Um encarregado de educação vê apenas os seus filhos; um professor vê apenas as suas turmas."),
                        ("Registo de auditoria", "As ações sensíveis ficam com data e hora, autor, endereço IP e valores antes e depois da alteração."),
                        ("Cópias de segurança", "São mantidas cópias de segurança para restaurar os dados após um erro."),
                        ("Dados exportáveis", "Pode exportar os seus dados (listas, fichas, recibos) para os guardar ou transmitir a uma autoridade."),
                    ]),
                    ("note", "Proteja as suas credenciais, conceda apenas os acessos necessários e verifique as informações antes de as partilhar. Consulte as condições de utilização e a política de privacidade publicadas no site."),
                ],
            },
            {
                "eyebrow": "05 — Começar",
                "title": "Primeiros passos",
                "blocks": [
                    ("cards", [
                        ("01 · Criar o espaço", "Registe a sua instituição, escolha o seu país e a oferta. A experiência gratuita dura 7 dias, sem cartão bancário."),
                        ("02 · Organizar", "Acrescente turmas, professores e alunos e verifique as informações."),
                        ("03 · Convidar", "Crie os acessos da equipa e das famílias. As credenciais são enviadas por e-mail ou SMS conforme a configuração."),
                        ("04 · Acompanhar", "Use os módulos adequados à sua organização e verifique os dados regularmente."),
                    ]),
                    ("p", "Continuam disponíveis perfis de demonstração para explorar a plataforma antes de criar a sua instituição."),
                ],
            },
            {
                "eyebrow": "06 — Apoio",
                "title": "Preços, disponibilidade e contacto",
                "blocks": [
                    ("p", "Prevalecem as ofertas, preços e condições publicados no site. A disponibilidade das funções e dos pagamentos depende da oferta, do país e dos serviços ativados."),
                    ("list", [
                        "Conhecer a plataforma: school-net-academy.onrender.com",
                        "Escrever-nos: utilize os contactos publicados no site.",
                    ]),
                    ("note", "Este guia é uma apresentação geral, não um contrato. Para as condições aplicáveis e os preços atualizados, consulte o site e contacte a nossa equipa."),
                ],
            },
        ],
    },
    "sw": {
        "file": "guide-school-net-academy-sw.pdf",
        "dir": "ltr",
        "ui": {
            "label": "MWONGOZO WA UTANGULIZI",
            "footer": "School Net Academy · Mwongozo wa vitendo",
            "site": "school-net-academy.onrender.com",
        },
        "cover": {
            "title1": "Jumuiya ya elimu,",
            "title2": "nafasi moja ya kusonga mbele.",
            "lead": "Gundua jinsi ya kupanga, kufuatilia na kusaidia maisha ya shule au chuo chako, kuanzia ombi la kwanza la usajili hadi matokeo.",
            "audience": "Mwongozo wa vitendo kwa uongozi, ofisi ya utawala, walimu, familia na wanafunzi.",
        },
        "chapters": [
            {
                "eyebrow": "01 — Gundua",
                "title": "Jukwaa moja kwa taasisi yako",
                "blocks": [
                    ("p", "School Net Academy inakusanya usimamizi wa shule na chuo kikuu katika nafasi moja mtandaoni. Kila mtu anaona kile ambacho jukumu lake linaruhusu, na kila taasisi inapanga mpangilio wake."),
                    ("cards", [
                        ("Uongozi na utawala", "Kusanya rekodi kwa pamoja, fuatilia shughuli, na tumia viashiria na ripoti kuongoza taasisi."),
                        ("Ofisi ya utawala", "Shughulikia maombi ya usajili, tunza faili za wanafunzi, kusanya ada na utoe risiti."),
                        ("Walimu", "Ona madarasa na ratiba zako, rekodi mahudhurio na alama, chapisha nyenzo za masomo."),
                        ("Familia", "Fuatilia mahudhurio, matokeo na malipo ya watoto wako kutoka nafasi yako. Unaona watoto wako tu."),
                        ("Wanafunzi", "Fikia njia yako ya masomo, kozi, alama na tarehe za mwisho katika nafasi ya elimu ya juu."),
                        ("Shule na vyuo vikuu", "Panga madarasa, vitivo, programu, vitengo vya masomo (LMD), mikopo na utetezi wa tasnifu katika nafasi moja."),
                    ]),
                    ("h", "Kwa nini uchague School Net Academy"),
                    ("list", [
                        "Kuandika upya kidogo: rekodi moja ya mwanafunzi inatumika kwa usajili, mahudhurio, alama, malipo na kadi.",
                        "Familia zinazofahamishwa: usajili, malipo na utoro vinaweza kuanzisha arifa ndani ya programu na, ikiwa imewashwa, SMS.",
                        "Fedha zilizo wazi: ada kwa kila darasa, ratiba za malipo, malipo ya sehemu, risiti zenye namba bila mapengo, na daftari la kila siku la fedha taslimu.",
                        "Jukwaa moja kwa shule na chuo kikuu, lenye ruhusa zinazolingana na kila jukumu.",
                        "Data iliyolindwa: nakala za akiba za mara kwa mara, kumbukumbu ya ukaguzi yenye muda, na kuhamisha data yako wakati wowote.",
                        "Imeundwa kwa Afrika: bei zinaonyeshwa kwa FCFA, zinabadilishwa kwa sarafu ya nchi yako, na njia za malipo ya simu kulingana na nchi.",
                    ]),
                ],
            },
            {
                "eyebrow": "02 — Panga",
                "title": "Kuanzia usajili hadi maisha ya kila siku",
                "blocks": [
                    ("cards", [
                        ("Udahili", "Pokea maombi, pitia faili, fuatilia kila uamuzi na ubadilishe mwombaji aliyekubaliwa kuwa mwanafunzi aliyesajiliwa. Namba ya usajili, faili na ada za usajili vinaweza kuundwa kiotomatiki."),
                        ("Wanafunzi, madarasa na timu", "Simamia rekodi, walezi, madarasa, idadi ya wanafunzi na walimu. Kila mwanafunzi hupata namba ya usajili ya kipekee."),
                        ("Mahudhurio na ratiba", "Andaa vipindi kwa darasa, chumba au ukumbi wa mihadhara, kisha rekodi mahudhurio, kuchelewa na utoro kwa mibofyo michache."),
                        ("Alama, wastani na ripoti", "Ingiza alama kwa kila muhula, hesabu wastani wenye uzito na uandae ripoti za wanafunzi. Kanuni za tathmini zinaweza kurekebishwa kwa nchi yako."),
                        ("Kozi za mtandaoni", "Chapisha nyenzo, mazoezi na maswali. Wanafunzi wanazipata katika nafasi yao binafsi, kama rasimu au zilizochapishwa."),
                        ("Maktaba", "Katalogi, nakala zilizopo, mikopo, kurudisha na vikumbusho vya kuchelewa."),
                    ]),
                    ("h", "Elimu ya juu"),
                    ("p", "Kwa vyuo vikuu na taasisi, panga vitivo, programu za Shahada ya Kwanza, Uzamili au Uzamivu, vitengo vya masomo vyenye mikopo na saa zake, kumbi za mihadhara, utetezi wa tasnifu na mgawo wa walimu. Akaunti za vyuo vikuu huwashwa kwa msaada wa timu yetu."),
                ],
            },
            {
                "eyebrow": "03 — Fuatilia",
                "title": "Fedha, mawasiliano na kadi",
                "blocks": [
                    ("h", "Ada za shule na risiti"),
                    ("list", [
                        "Weka ada za kila darasa au ngazi; ratiba ya malipo inatengenezwa kiotomatiki (usajili, awamu, chakula, usafiri).",
                        "Malipo ya sehemu yanakubaliwa; kiasi kinachozidi salio kinakataliwa.",
                        "Kila malipo hutoa risiti yenye namba mfululizo (kwa mfano REC-2026-000001) na ankara (FAC-2026-0001).",
                        "Punguzo na udhamini vinagawanywa kulingana na tarehe za malipo.",
                        "Daftari la fedha la kila siku linarekodi fedha za mwanzo, hesabu na tofauti yoyote, pamoja na kuhamisha CSV.",
                    ]),
                    ("h", "Malipo ya simu na njia nyingine"),
                    ("p", "Kulingana na nchi, taasisi na mtoa huduma aliyewashwa, malipo ya mtandaoni yanaweza kupitia Malipo ya Simu. Fedha taslimu, hundi na uhamisho wa benki bado zinafuatiliwa kwenye jukwaa. Ada za mtoa huduma zinafuata masharti yake; malipo huthibitishwa baada ya ukaguzi."),
                    ("h", "Mawasiliano na familia"),
                    ("p", "Chapisha matangazo yanayolenga wazazi, walimu au wanafunzi. Arifa za ndani ya programu na SMS hutegemea mipangilio ya taasisi na watoa huduma waliowashwa."),
                    ("h", "Kadi za shule"),
                    ("p", "Kila mwanafunzi anaweza kupata kadi yenye msimbo wa QR, msimbo wa baa na, kulingana na vifaa, kadi ya NFC. Kusoma kadi kunarekodi mahudhurio. Kadi za walimu na wafanyakazi zinasimamiwa kwa njia hiyo hiyo."),
                ],
            },
            {
                "eyebrow": "04 — Linda",
                "title": "Usalama, majukumu na data",
                "blocks": [
                    ("cards", [
                        ("Majukumu yaliyotengana", "Kila akaunti inaona tu kile jukumu lake linaruhusu. Mzazi anaona watoto wake tu; mwalimu anaona madarasa yake tu."),
                        ("Kumbukumbu ya ukaguzi", "Vitendo nyeti vina muda, mwandishi, anwani ya IP na thamani kabla na baada ya mabadiliko."),
                        ("Nakala za akiba", "Nakala za akiba zinatunzwa ili data irejeshwe baada ya kosa."),
                        ("Data inayoweza kuhamishwa", "Unaweza kuhamisha data yako (orodha, faili, risiti) kuihifadhi au kuituma kwa mamlaka."),
                    ]),
                    ("note", "Linda taarifa zako za kuingia, toa ruhusa zinazohitajika tu na hakiki taarifa kabla ya kuzishiriki. Soma masharti ya matumizi na sera ya faragha iliyochapishwa kwenye tovuti."),
                ],
            },
            {
                "eyebrow": "05 — Anza",
                "title": "Hatua za kwanza",
                "blocks": [
                    ("cards", [
                        ("01 · Unda nafasi", "Sajili taasisi yako, chagua nchi yako na mpango wako. Jaribio la bure ni siku 7, bila kadi ya benki."),
                        ("02 · Panga", "Ongeza madarasa, walimu na wanafunzi, kisha hakiki taarifa."),
                        ("03 · Alika", "Unda ruhusa za timu yako na za familia. Taarifa za kuingia zinatumwa kwa barua pepe au SMS kulingana na mipangilio."),
                        ("04 · Fuatilia", "Tumia moduli zinazofaa mpangilio wako na hakiki data mara kwa mara."),
                    ]),
                    ("p", "Wasifu wa majaribio bado unapatikana kwa kuchunguza jukwaa kabla ya kuunda taasisi yako."),
                ],
            },
            {
                "eyebrow": "06 — Msaada",
                "title": "Bei, upatikanaji na mawasiliano",
                "blocks": [
                    ("p", "Mipango, bei na masharti yaliyochapishwa kwenye tovuti ndiyo yanayotumika. Upatikanaji wa kazi na malipo unategemea mpango, nchi na huduma zilizowashwa."),
                    ("list", [
                        "Gundua jukwaa: school-net-academy.onrender.com",
                        "Tuandikie: tumia taarifa za mawasiliano zilizochapishwa kwenye tovuti.",
                    ]),
                    ("note", "Mwongozo huu ni utangulizi wa jumla, si mkataba. Kwa masharti yanayotumika na bei za sasa, angalia tovuti na wasiliana na timu yetu."),
                ],
            },
        ],
    },
    "ar": {
        "file": "guide-school-net-academy-ar.pdf",
        "dir": "rtl",
        "ui": {
            "label": "دليل التعريف",
            "footer": "School Net Academy · دليل عملي",
            "site": "school-net-academy.onrender.com",
        },
        "cover": {
            "title1": "مجتمع تربوي،",
            "title2": "ومساحة واحدة للتقدم.",
            "lead": "اكتشف كيف تنظّم مدرستك أو جامعتك وتتابعها وتدعم حياتها اليومية، من أول طلب تسجيل حتى النتائج.",
            "audience": "دليل عملي لإدارات المؤسسات والسكرتارية والمعلمين والأسر والطلاب.",
        },
        "chapters": [
            {
                "eyebrow": "01 — اكتشف",
                "title": "منصة واحدة لمؤسستك",
                "blocks": [
                    ("p", "تجمع School Net Academy إدارة المدارس والجامعات في مساحة إلكترونية واحدة. يرى كل شخص ما يسمح به دوره، وتضبط كل مؤسسة تنظيمها الخاص."),
                    ("cards", [
                        ("الإدارة والقيادة", "اجمع الملفات في مكان واحد، وتابع النشاط، واستخدم المؤشرات والتقارير لتوجيه المؤسسة."),
                        ("السكرتارية", "عالج طلبات التسجيل، واحتفظ بملفات التلاميذ والطلاب، وحصّل الرسوم وأصدر الإيصالات."),
                        ("المعلمون", "اطلع على فصولك وجداولك، وسجّل الحضور والدرجات، وانشر المواد الدراسية."),
                        ("الأسر", "تابع حضور أبنائك ونتائجهم ومدفوعاتهم من مساحتك. لا ترى إلا أبناءك."),
                        ("الطلاب", "ادخل إلى مسارك الدراسي ودروسك ودرجاتك ومواعيدك في مساحة التعليم العالي."),
                        ("المدارس والجامعات", "نظّم الفصول والكليات والتخصصات ووحدات التدريس (LMD) والأرصدة ومناقشات الرسائل في مساحة واحدة."),
                    ]),
                    ("h", "لماذا تختار School Net Academy"),
                    ("list", [
                        "إعادة إدخال أقل: ملف تلميذ واحد يخدم التسجيل والحضور والدرجات والمدفوعات والبطاقات.",
                        "أسر على علم: التسجيلات والمدفوعات والغيابات يمكن أن تُنشئ إشعاراً داخل التطبيق، وعند تفعيله رسالة نصية SMS.",
                        "مالية واضحة: رسوم لكل فصل، وجداول دفع، ودفعات جزئية، وإيصالات مرقمة بالتسلسل دون فجوات، وصندوق يومي.",
                        "منصة واحدة للمدرسة والجامعة، مع صلاحيات تناسب كل دور.",
                        "بيانات محمية: نسخ احتياطية منتظمة، وسجل تدقيق مؤرخ، وتصدير بياناتك في أي وقت.",
                        "مصممة لأفريقيا: الأسعار بالفرنك الأفريقي (FCFA) ومحوّلة إلى عملة بلدك، وخيارات دفع عبر الهاتف المحمول حسب البلد.",
                    ]),
                ],
            },
            {
                "eyebrow": "02 — نظّم",
                "title": "من التسجيل إلى الحياة اليومية",
                "blocks": [
                    ("cards", [
                        ("القبول", "استقبل الطلبات، وراجع الملفات، وتابع كل قرار، وحوّل المتقدم المقبول إلى تلميذ مسجّل. يمكن إنشاء رقم التسجيل والملف ورسوم التسجيل تلقائياً."),
                        ("التلاميذ والفصول والفرق", "أدر الملفات والأولياء والفصول وأعداد التلاميذ والمعلمين. يحصل كل تلميذ على رقم تسجيل فريد."),
                        ("الحضور والجداول", "حضّر الحصص حسب الفصل أو القاعة أو المدرج، ثم سجّل الحضور والتأخر والغياب بنقرات قليلة."),
                        ("الدرجات والمعدلات والكشوف", "أدخل الدرجات لكل فصل، واحسب المعدلات المرجحة، وأعدّ كشوف النقاط. يمكن تكييف قواعد التقييم مع بلدك."),
                        ("الدروس عبر الإنترنت", "انشر المواد والتمارين والاختبارات. يجدها الطلاب في مساحتهم الشخصية، كمسودات أو منشورة."),
                        ("المكتبة", "الفهرس والنسخ المتاحة والإعارات والإرجاع والتنبيه بالتأخير."),
                    ]),
                    ("h", "التعليم العالي"),
                    ("p", "للجامعات والمعاهد، نظّم الكليات وبرامج الإجازة والماستر والدكتوراه، ووحدات التدريس بأرصدتها وساعاتها، والمدرجات ومناقشات الرسائل وتكليف الأساتذة. تُفعَّل حسابات الجامعات بمساعدة الفريق."),
                ],
            },
            {
                "eyebrow": "03 — تابِع",
                "title": "المالية والتواصل والبطاقات",
                "blocks": [
                    ("h", "الرسوم المدرسية والإيصالات"),
                    ("list", [
                        "حدّد رسوم كل فصل أو مستوى؛ يُنشأ جدول الدفع تلقائياً (التسجيل، الأقساط، المطعم، النقل).",
                        "تُقبل الدفعات الجزئية؛ ويُرفض أي مبلغ يتجاوز الرصيد.",
                        "كل دفعة تنتج إيصالاً مرقماً بالتسلسل (مثلاً REC-2026-000001) وفاتورة (FAC-2026-0001).",
                        "توزَّع الخصومات والمنح بنسبة على تواريخ الاستحقاق.",
                        "يسجّل الصندوق اليومي رصيد البداية والعدّ وأي فرق، مع تصدير بصيغة CSV.",
                    ]),
                    ("h", "الدفع عبر الهاتف المحمول وطرق أخرى"),
                    ("p", "حسب البلد والمؤسسة ومزوّد الخدمة المفعَّل، قد تمر المدفوعات الإلكترونية عبر الدفع بالهاتف المحمول. تبقى النقود والشيكات والتحويلات البنكية مسجلة في المنصة. تخضع رسوم المزوّد لشروطه، ولا تُعتمد أي دفعة إلا بعد التحقق منها."),
                    ("h", "التواصل مع الأسر"),
                    ("p", "انشر إعلانات موجهة للأولياء أو المعلمين أو الطلاب. تعتمد الإشعارات داخل التطبيق والرسائل النصية SMS على إعدادات المؤسسة والمزوّدين المفعّلين."),
                    ("h", "البطاقات المدرسية"),
                    ("p", "يمكن لكل تلميذ الحصول على بطاقة تحمل رمز QR وشريطاً رقمياً (باركود) وشارة NFC حسب التجهيزات المتوفرة. يسجّل المسح الحضور. تُدار بطاقات المعلمين والطاقم بالطريقة نفسها."),
                ],
            },
            {
                "eyebrow": "04 — احمِ",
                "title": "الأمان والأدوار والبيانات",
                "blocks": [
                    ("cards", [
                        ("أدوار منفصلة", "يرى كل حساب ما يسمح به دوره فقط. لا يرى الولي إلا أبناءه، ولا يرى المعلم إلا فصوله."),
                        ("سجل تدقيق", "تُسجَّل العمليات الحساسة بالتاريخ والوقت ومؤلفها وعنوان IP والقيم قبل التعديل وبعده."),
                        ("نسخ احتياطية", "تُحفظ نسخ احتياطية لاستعادة البيانات بعد أي خطأ."),
                        ("بيانات قابلة للتصدير", "صدّر بياناتك (القوائم والملفات والإيصالات) للاحتفاظ بها أو إرسالها إلى جهة رسمية."),
                    ]),
                    ("note", "احمِ بيانات الدخول، وامنح الصلاحيات الضرورية فقط، وتحقق من المعلومات قبل مشاركتها. اطلع على شروط الاستخدام وسياسة الخصوصية المنشورة على الموقع."),
                ],
            },
            {
                "eyebrow": "05 — ابدأ",
                "title": "الخطوات الأولى",
                "blocks": [
                    ("cards", [
                        ("01 · أنشئ مساحتك", "سجّل مؤسستك، واختر بلدك وعرضك. التجربة المجانية مدتها 7 أيام، دون بطاقة بنكية."),
                        ("02 · نظّم", "أضف الفصول والمعلمين والتلاميذ، ثم تحقق من المعلومات."),
                        ("03 · ادعُ", "أنشئ حسابات فريقك وحسابات الأسر. تُرسل بيانات الدخول بالبريد الإلكتروني أو الرسائل النصية حسب الإعدادات."),
                        ("04 · تابِع", "استخدم الوحدات المناسبة لتنظيمك وتحقق من البيانات بانتظام."),
                    ]),
                    ("p", "تبقى ملفات تجريبية متاحة لاستكشاف المنصة قبل إنشاء مؤسستك."),
                ],
            },
            {
                "eyebrow": "06 — الدعم",
                "title": "الأسعار والتوفر والتواصل",
                "blocks": [
                    ("p", "تسري العروض والأسعار والشروط المنشورة على الموقع. يتوقف توفر الوظائف والمدفوعات على العرض والبلد والخدمات المفعّلة."),
                    ("list", [
                        "اكتشف المنصة: school-net-academy.onrender.com",
                        "راسلنا: استخدم بيانات الاتصال المنشورة على الموقع.",
                    ]),
                    ("note", "هذا الدليل عرض عام وليس عقداً. للاطلاع على الشروط المعمول بها والأسعار المحدّثة، راجع الموقع وتواصل مع فريقنا."),
                ],
            },
        ],
    },
}
