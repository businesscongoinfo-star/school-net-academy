# School Net Academy

Plateforme complète (full-stack) de gestion **d'écoles et d'universités** au Congo :
inscriptions, élèves, étudiants, classes, facultés, filières LMD, unités d'enseignement,
emploi du temps, bibliothèque, présences, paiements, résultats, cours en ligne et annonces —
avec authentification, tableau de bord, CRUD complet et base de données persistante.

L'interface est en français et reprend l'identité du site public **School Net Academy**
(Brazzaville, République du Congo), désormais intégré à l'application.

---

## Nouveautés — pack « avancé »

| Fonction | Où | Détail |
| --- | --- | --- |
| **Rapports & analyses** | `/app/rapports` | 4 indicateurs clés (effectif, présence, recouvrement, moyenne), séries 6 mois, performance par classe, **score de risque de décrochage** par élève avec motifs, recommandations automatiques et export CSV |
| **Recherche globale ⌘K** | Barre supérieure | Palette de commandes (`Ctrl/⌘ + K`, ou `/`) : élèves, enseignants, classes, filières, paiements, annonces + navigation rapide, filtrage par rôle |
| **Import CSV d'élèves** | `/app/eleves` → Importer | Fichier ou copier-coller Excel, analyse (`dry run`) avant écriture, détection des doublons, cartes scolaires émises, modèle téléchargeable |
| **Portabilité des données** | API | `GET /api/export/students.csv` et `GET /api/export/backup.json` (sauvegarde complète, réservée à l'administration) |
| **Mode sombre** | Barre supérieure / menu | Clair → sombre → automatique, mémorisé par navigateur |
| **Application installable (PWA)** | `/manifest.webmanifest`, `/sw.js` | Installation sur mobile/ordinateur, coquille hors-ligne, raccourcis Présences et Rapports |
| **Préparation Google Play (Android/TWA)** | [`docs/GOOGLE_PLAY.md`](docs/GOOGLE_PLAY.md) | PWA et contrôle local prêts; origine, identifiant Android, signature, Digital Asset Links et publication restent à finaliser |

## Carte scolaire et cloisonnement des données

La carte d'identité scolaire est un vrai document, pas un simple aperçu :

- **Recto** : photo d'identité, nom, classe ou filière, matricule, date de naissance,
  code de carte, validité, QR code de vérification et code-barres Code 128 pleine largeur.
- **Verso** : conditions d'utilisation, QR de vérification, zones de signature et de cachet.
- **Format physique** 85,6 × 54 mm, impression recto/verso automatique (`Ctrl/⌘ + P`).
- **QR vérifiable** : le scan ouvre `/verifier/<code>`, une page publique qui affiche le
  titulaire, sa classe et la validité de la carte — sans exposer la moindre donnée sensible.
  Le personnel connecté peut enchaîner sur la **signature de présence**.

Le cloisonnement est appliqué **côté serveur** (et pas seulement masqué à l'écran) :

| Profil | Voit | Ne voit pas |
| --- | --- | --- |
| Direction | tout | — |
| Enseignant | identité, classe, photo, notes et moyennes, carte | état civil, tuteur, coordonnées, scolarité, paiements, observations internes |
| Parent | tout sur son enfant uniquement | les autres élèves |

Les champs retirés sont remplacés par un cadenas explicite (« Réservé à la direction »)
pour que chacun comprenne pourquoi l'information n'apparaît pas.

## Finition « ultra pro »

- **Design system affiné** : échelle typographique resserrée, titres équilibrés (`text-wrap: balance`),
  chiffres tabulaires, ombres plus douces, transitions homogènes, reflet animé des squelettes.
- **Micro-interactions** : survol des cartes d'indicateurs, accent sur la ligne de tableau survolée,
  états pressés des boutons, apparition douce des pages.
- **Accessibilité** : anneau de focus visible partout, lien « Aller au contenu principal »,
  `prefers-reduced-motion` respecté, contrastes du thème sombre revus, libellés ARIA et régions `aria-live`.
- **Guidage** : barre de progression globale pendant les chargements, alerte de perte de connexion,
  aide des raccourcis clavier (touche `?`).
- **Partage & référencement** : Open Graph + Twitter Card avec visuel 1200×630, données structurées
  JSON-LD, `robots.txt`, `sitemap.xml`.
- **Sécurité & cache** : en-têtes `nosniff`, `Referrer-Policy`, `X-Frame-Options`, HSTS,
  `Permissions-Policy` et politique de cache (assets immuables, `sw.js` revalidé, API `no-store`).

---

## Démarrage rapide

```bash
npm install
npm run build     # compile l'interface (Vite)
npm start         # démarre l'API + l'interface sur http://localhost:3000
```

La base SQLite est créée automatiquement au premier lancement. **Sur un serveur de
production, elle démarre vide** : l'établissement se crée depuis `/inscription`, puis
la direction importe ou saisit ses élèves, classes et enseignants. Aucune donnée fictive
n'est injectée et aucun bandeau « démo » n'apparaît dans l'application.

En local uniquement (`npm start` sans `NODE_ENV=production`), `server/seed.js` génère un
établissement de test mêlant école et université (≈238 inscrits dont 48 étudiants,
9 classes, 4 facultés, 8 filières, 210 UE, 760+ paiements, emploi du temps, bibliothèque,
présences, notes, admissions, cours, annonces) pour travailler sans saisie préalable.

### Comptes de test (développement local)

Mot de passe commun : **`demo1234`** — ces raccourcis ne sont proposés que par
`npm run dev:web`, jamais sur la version en production.

| Profil | Identifiant | Accès |
| --- | --- | --- |
| Direction | `direction@schoolnet.academy` | Accès complet à tous les modules + abonnement |
| Enseignant | `prof.mbemba@schoolnet.academy` | Élèves, classes, résultats, cours, annonces |
| Parent | `parent.ondongo@schoolnet.academy` | Ses 2 enfants, paiements, résultats, annonces |
| Super admin | `superadmin@schoolnet.academy` | Espace `/plateforme` : établissements, équipe, abonnements, newsletter, SMS |
| Gestionnaire | `gestion@schoolnet.academy` | Plateforme complète sauf journal SMS filtré |
| Support / Financier / Marketeur / Closer | `support@` · `finance@` · `marketing@` · `closer@schoolnet.academy` | Accès restreints selon le rôle |

Sur l'écran de connexion, trois boutons permettent de se connecter en un clic avec
chacun de ces profils.

---

## Fonctionnalités

### Authentification & rôles
- Connexion par e-mail + mot de passe, session persistante en cookie `HttpOnly` (30 jours).
- Mots de passe hachés avec `scrypt` (sel aléatoire, comparaison à temps constant).
- Trois rôles contrôlés côté serveur : **direction**, **enseignant**, **parent**.
- Un parent ne voit strictement que les données de ses enfants (élèves, paiements, notes,
  fil d'activité, échéances).
- Gestion du profil et du mot de passe, déconnexion.
- **Mot de passe oublié** : lien à usage unique valable 30 minutes (`/mot-de-passe-oublie`).
- **Connexion sociale** Google / Facebook (OAuth 2.0) en complément de l'e-mail.

### Plateforme multi-établissements
- Inscription en libre-service (`/inscription`) : établissement, **pays parmi la liste complète du
  monde**, devise déduite automatiquement, offre choisie, compte de direction.
- **Essai gratuit de 7 jours** puis blocage de l'accès (HTTP 402) et redirection vers
  `/app/abonnement` : Mobile Money, carte bancaire, virement ou espèces.
- **Compte super administrateur** créé/mis à jour au démarrage depuis `SUPERADMIN_EMAIL` /
  `SUPERADMIN_PASSWORD` (`SUPERADMIN_EMAIL_ALIASES` accepte des variantes d'écriture de la
  même boîte) ; la connexion ouvre directement `/plateforme`.
- **Super administration** `/plateforme` avec rôles serveur : `owner`, `manager`, `support`,
  `finance`, `marketing`, `closer` — chacun ne voit que ses onglets.
- **Newsletter** : formulaire public, base d'abonnés, studio de campagnes et envoi.
- **Notifications automatiques multi-canaux** (in-app + e-mail Resend/SMTP + SMS) sur
  toutes les actions : inscription, paiement, facture, note, absence/retard, annonce publiée,
  admission reçue et décidée, création/modification d'une fiche enseignant, publication d'un
  cours — voir `docs/MODULE_NOTIFICATIONS.md`. Fournisseur e-mail : `RESEND_API_KEY`
  (+ `MAIL_FROM`) ou SMTP, **réglable depuis `/plateforme` → Intégrations** ; passerelle SMS
  (HTTP JSON, Brevo, **eSMS Africa**, Twilio, Africa's Talking ou téléphone Android) **réglable depuis `/plateforme` → Journal SMS**.
  eSMS Africa accepte une clé sandbox `esms_test_…` (simulation sans livraison) ou live `esms_live_…` ; l’écran peut vérifier la clé et la route +242 par lecture seule, sans envoyer de SMS. `+242` est le Congo-Brazzaville, `+243` la RDC. La disponibilité réelle de la route et l’approbation de l’expéditeur dépendent du compte eSMS.
  Chaque message est conservé et peut être relancé depuis l'administration
  (`/platform/emails/:id/retry`, `/platform/sms/:id/retry`, relance en lot des échecs).
  **Mise en route sans domaine** : un relais SMTP qui vérifie une simple adresse
  d'expédition suffit — Gmail (mot de passe d'application, `smtp.gmail.com:587`) ou Brevo
  (`smtp-relay.brevo.com:587`, 300 e-mails/jour). Resend n'accepte d'écrire à vos familles
  qu'après vérification d'un domaine dont vous publiez DKIM/SPF : `/api/health` renvoie
  `mail.senderDomainExists`, `mail.senderVerified` et `mail.advice`, et l'écran
  *Intégrations* affiche les enregistrements DNS à publier. La réception de la boîte
  `businesscongo.info@gmail.com` (lecture seule, en-têtes/texte, propriétaire uniquement,
  purge à 90 jours) est documentée dans `docs/RECEPTION_GMAIL.md`.
- **Photo d'identité** de l'élève ajoutée à l'inscription (recadrée et compressée dans le
  navigateur, 480 px + vignette 112 px) : imprimée sur la carte scolaire et affichée dans
  les listes et le pointage.
- **Pointage par carte avec statut choisi** : un scan (QR, douchette, badge NFC) valide
  Présent, Retard, Absent ou Excusé ; le statut précédent est conservé et signalé.
- **Assistance intégrée** : chaque établissement ouvre un ticket depuis `/app/assistance`,
  suit les réponses de l'équipe et poursuit la conversation ; l'équipe plateforme traite les
  demandes dans `/plateforme` → Assistance. Toute réponse de l'équipe notifie l'école
  (in-app + e-mail), tout message de l'école notifie l'équipe.
- **Relance d'un établissement en un clic** depuis `/plateforme` → Établissements
  (e-mail + SMS au responsable, tracé dans le journal d'audit).
- **Supervision honnête** : le point d'état des services lit les réglages réellement
  enregistrés (e-mail, SMS) et affiche les messages en attente ou en échec.
- **Assistant IA** « School Net IA » : clé OpenAI enregistrée depuis `/plateforme` →
  **Intégrations** → « Assistant IA (OpenAI) » (aucun redéploiement), sinon `OPENAI_API_KEY`,
  sinon repli local hors ligne. L'écran affiche l'empreinte de la clé (`••••nSQA`), le modèle
  (`gpt-4o-mini` par défaut) et le résultat du dernier test avec sa latence.

### Tableau de bord
- KPI contextuels par rôle (effectifs, encaissements 30 jours, reste à recouvrer, moyenne).
- Courbe des encaissements sur 6 mois, répartition des moyens de paiement, effectifs par niveau.
- Activité récente, échéances à venir, dernières annonces, classes les plus remplies.
- Raccourcis « Nouvel élève » et « Encaisser » qui ouvrent directement le formulaire.

### Modules (CRUD complet)

| Module | Actions |
| --- | --- |
| **Élèves** | Créer, modifier, consulter (tiroir détaillé : identité, scolarité, paiements, résultats), supprimer, rechercher, filtrer par classe/statut, paginer |
| **Classes** | Créer, modifier, supprimer, consulter l'effectif, suivre le remplissage et les frais |
| **Enseignants** | **Fiche complète** : état civil, pièce d'identité, diplôme, contrat, salaire et coordonnées bancaires (direction), contact d'urgence, **photo** ; matricule `ENS-AAAA-NNN` automatique, fiche détaillée (affectations), filtres statut/contrat, export CSV, journal d'audit — voir `docs/MODULE_FICHE_ENSEIGNANT.md` |
| **Inscriptions** | Créer un dossier, changer de statut (optimiste), accepter/refuser, **convertir en élève inscrit** (matricule + frais générés), modifier, supprimer |
| **Paiements** | Enregistrer, modifier, supprimer, marquer payé / repasser en attente (optimiste), filtrer par statut, moyen et type |
| **Paiements avancés** (module 2) | Plans de frais et échéanciers, remises et bourses, factures, encaissements partiels, **reçus séquentiels**, rapprochement, relances J-7/J/J+7, caisse journalière avec écart, Mobile Money (MTN / Airtel / Orange) — voir `docs/MODULE_2_PAIEMENTS.md` |
| **Résultats** | Saisir, modifier, supprimer des notes par matière et trimestre, moyennes pondérées, classement, taux de réussite |
| **Cours en ligne** | Créer, modifier, supprimer, publier/dépublier (optimiste) avec couverture colorée ; **programme détaillé** (chapitres, leçons, exercices, quiz, ressources), durée et compteurs recalculés automatiquement, recherche/filtres, statistiques par matière et niveau — voir `docs/MODULE_COURS_EN_LIGNE.md` |
| **Messagerie & résultats** | Les familles écrivent à l'école (support, scolarité, **sécurité**, santé, paiement) et reçoivent la réponse par e-mail et SMS ; l'école publie les résultats d'un trimestre et **chaque famille est prévenue individuellement** (moyenne + rang). Cartes dédiées sur les tableaux de bord des quatre rôles — voir `docs/MESSAGERIE_ET_RESULTATS.md` |
| **Annonces** | Rédiger, publier/dépublier (optimiste), cibler une audience, supprimer |
| **Facultés** | Créer, modifier, supprimer (protection si filières rattachées), consulter les filières et effectifs |
| **Filières** | Licence, Master, Doctorat, BTS, Certificat : durée, crédits, frais, statut, maquette et étudiants |
| **Unités d'enseignement** | Codes, semestres, crédits, volumes horaires, enseignant affecté, statut |
| **Emploi du temps** | Planning hebdomadaire par classe ou filière : jour, horaires, salle, enseignant, type de séance |
| **Bibliothèque** | Catalogue et exemplaires, prêt, retour (optimiste), retards, disponibilité recalculée |
| **Présences** | Pointage par classe/filière et par séance, marquage rapide optimiste, « tout présent », taux du jour, **pointage par carte** (QR / douchette / badge NFC) |
| **Cartes scolaires** | Une carte d'identité par élève et par étudiant : QR code, code-barres **Code 128**, badge **NFC**, aperçu, impression, réémission, association d'un badge, signature de présence en un clic |

### Cartes scolaires & pointage sans contact
- **Carte émise automatiquement** à la création d'un élève (code unique `SNA-26-XXXXXX`,
  année scolaire, validité, classe/filière, matricule, date de naissance, tuteur).
- **QR code** (URL de pointage, donc lisible par n'importe quel téléphone) et **code-barres
  Code 128** (douchettes USB / Bluetooth) imprimés sur la carte, rendus côté navigateur.
- **Badge NFC** : programmation d'un support (écriture d'URL NDEF) ou association d'un badge
  existant, via Web NFC (Chrome Android) ; repli automatique sur le QR / la douchette ailleurs.
- **Signature de présence** : scan → recherche par code carte, tag NFC, matricule ou URL,
  enregistrement du pointage du jour (présent / retard), détection du doublon (« déjà pointé »),
  notification et mise à jour immédiate des compteurs.
- Impression au format carte bancaire (85,6 × 54 mm) et page « Cartes scolaires » dédiée
  (statistiques, filtres, aperçu, actions).

### Expérience utilisateur
- Mise en page avec barre latérale (navigation adaptée au rôle) et barre supérieure collante.
- **Mises à jour optimistes** sur les changements de statut, publications et suppressions,
  avec retour arrière automatique et notification en cas d'échec.
- **États de chargement** : squelettes de tableaux et de cartes, boutons avec *spinner*.
- **États vides** dédiés (aucune donnée, aucun résultat de recherche, erreur réseau avec
  bouton « Réessayer »).
- Toasts de confirmation, dialogues de confirmation avant suppression,
  validation formulaire avec messages en français.
- Responsive : barre latérale coulissante, grilles adaptatives, tableaux défilables,
  tiroirs plein écran sur mobile.
- Site public (accueil, fonctionnalités, modules, admissions, contact) + page de connexion
  avec panneau de marque (aucun compte pré-rempli en production).
- **Export CSV** (séparateur `;`, UTF-8 BOM, compatible Excel) sur les élèves, les paiements,
  les enseignants, les résultats, les présences et la bibliothèque.
- **Bulletins imprimables** : fiche officielle par élève (matières, coefficients, points,
  moyenne, rang, mention, décision, signatures) prête à imprimer ou à enregistrer en PDF.
- **Titre d'onglet par page** et **écran de reprise** en cas d'erreur de rendu.
- **Emploi du temps protégé** : un créneau déjà pris (classe, filière, enseignant ou salle)
  est refusé avec un message explicite, à la création comme à la modification.
- **Historique protégé** : un élève qui a des paiements, notes ou présences ne peut pas être
  supprimé — l'interface invite à l'archiver (statut « Parti »).

---

## Stack technique

| Couche | Technologie |
| --- | --- |
| Frontend | React 19, TypeScript, Vite, React Router, TanStack Query, Recharts, Lucide, `qrcode.react` (QR), `jsbarcode` (Code 128) |
| Styles | CSS design system maison (variables, composants, responsive), polices Inter & Sora auto-hébergées |
| Backend | Node.js 22, Express 4, validation Zod |
| Base de données | SQLite via `node:sqlite` (module natif, aucune dépendance binaire) |
| Sécurité | `scrypt`, sessions SQL, cookies `HttpOnly`/`SameSite=Lax`, RBAC, requêtes paramétrées |

Un seul processus sert l'API `/api/*` et l'interface compilée : aucun proxy, aucune
configuration CORS, des URL relatives partout.

---

## Scripts

| Commande | Description |
| --- | --- |
| `npm start` | Démarre le serveur (API + interface compilée) sur le port 3000 |
| `npm run build` | Compile l'interface React dans `web/dist` |
| `npm run dev` | Serveur API en mode *watch* (rechargement automatique) |
| `npm run dev:web` | Serveur Vite avec HMR (proxy `/api` vers `localhost:3000`) |
| `npm run seed` | Remplit la base si elle est vide |
| `npm run seed:reset` | Efface et régénère le jeu de données de test |
| `npm run typecheck` | Vérification TypeScript de l'interface |
| `node scripts/smoke.mjs` | Test de rendu de toutes les pages avec les données réelles |
| `npm run audit` | Recette fonctionnelle de l'API : 125 vérifications (CRUD, droits, plateforme, intégrations, IA, erreurs) |
| `npm run check` | Enchaîne typecheck + build + rendu des pages + audit API + vérification « production » |
| `npm run check:prod` | Base neuve en `NODE_ENV=production` : démarrage vide, inscription, reconnexion, redémarrage |

### Développement avec rechargement à chaud

```bash
# terminal 1 — API
npm run dev

# terminal 2 — interface
npm run dev:web   # http://localhost:5173 (proxy /api vers :3000)
```

---

## Architecture

```
school-net-academy/
├── server/
│   ├── index.js            # application Express, routes, service des fichiers statiques
│   ├── db.js               # connexion SQLite, schéma, helpers de requêtes
│   ├── auth.js             # hachage, sessions, cookies, middlewares de rôle
│   ├── helpers.js          # erreurs HTTP, validation, portées parent, références
│   ├── seed.js             # jeu de données de test déterministe (local)
│   └── routes/             # auth, dashboard, students, classes, teachers,
│                           # admissions, payments, courses, announcements, grades, meta
├── web/
│   ├── index.html
│   ├── vite.config.ts
│   └── src/
│       ├── main.tsx, App.tsx
│       ├── styles.css      # design system complet
│       ├── lib/            # api, auth, types, formatage, libellés, query client
│       ├── components/     # ui, overlays, charts, layout, toast
│       └── pages/          # Landing, Login, Dashboard, Students, Classes, Teachers,
│                           # Admissions, Payments, Results, Courses, Announcements,
│                           # Faculties, Programs, Units, Timetable, Library, Attendance,
│                           # Settings, NotFound
├── scripts/smoke.mjs       # test de rendu SSR de toutes les pages
└── data/                   # base SQLite générée (ignorée par Git)
```

### Modèle de données

`users` · `sessions` · `students` · `classes` · `teachers` · `admissions` ·
`payments` · `courses` · `announcements` · `grades` ·
`faculties` · `programs` · `course_units` · `schedules` · `books` · `loans` · `attendance`

Relations principales : un élève appartient à une classe ; une classe a un enseignant
titulaire ; paiements et notes sont rattachés aux élèves (suppression en cascade) ;
un compte parent est lié à ses élèves via `students.guardian_user_id`.

Volet universitaire : une **faculté** regroupe des **filières** (`programs`), chaque filière
contient des **unités d'enseignement** (`course_units`, crédits + semestre) ; un étudiant
(`students.student_type = 'etudiant'`) est rattaché à une filière et à un niveau
(`academic_level` L1→M2) ; `schedules` planifie les séances d'une classe **ou** d'une filière ;
`books`/`loans` gèrent la bibliothèque (disponibilité = exemplaires − prêts en cours) ;
`attendance` enregistre présences, absences, retards et justificatifs par date et séance.

### API REST

| Méthode | Route | Rôle |
| --- | --- | --- |
| `POST` | `/api/auth/login`, `/api/auth/logout` | public |
| `GET` | `/api/auth/me` | authentifié |
| `PATCH` / `POST` | `/api/auth/profile`, `/api/auth/password` | authentifié |
| `GET` | `/api/dashboard` | authentifié (données filtrées) |
| `GET` | `/api/meta` | authentifié (listes de référence) |
| `GET/POST` | `/api/students` | lecture : tous rôles (portée parent) · écriture : direction |
| `GET/PATCH/DELETE` | `/api/students/:id` | idem |
| `GET/POST` | `/api/classes` | direction (lecture élargie) |
| `GET/PATCH/DELETE` | `/api/classes/:id` | direction |
| `GET/POST` | `/api/teachers` | direction (lecture pour enseignants) |
| `PATCH/DELETE` | `/api/teachers/:id` | direction |
| `GET/POST` | `/api/admissions` | direction |
| `PATCH/DELETE` | `/api/admissions/:id` | direction |
| `POST` | `/api/admissions/:id/enroll` | direction |
| `GET/POST` | `/api/payments` | lecture : direction/parent · écriture : direction |
| `PATCH/DELETE` | `/api/payments/:id` | direction |
| `GET` | `/api/grades/results` | direction, enseignant, parent |
| `POST` | `/api/grades` | direction, enseignant |
| `PATCH/DELETE` | `/api/grades/:id` | direction, enseignant |
| `GET/POST` | `/api/courses` | lecture : tous · écriture : direction/enseignant |
| `PATCH/DELETE` | `/api/courses/:id` | direction/enseignant |
| `GET/POST` | `/api/announcements` | lecture : filtrée par audience · écriture : direction |
| `PATCH/DELETE` | `/api/announcements/:id` | direction |

Toutes les listes acceptent des filtres (`search`, `status`, `level`, `classId`, `term`…)
et renvoient `{ items, stats }`. Les erreurs sont renvoyées au format
`{ error, details? }` avec le code HTTP approprié.

---


## Déploiement

L'application est un **serveur Node.js** (Express + SQLite) qui sert l'API et l'interface compilée
depuis un seul processus. Elle n'est donc **pas** un site statique : un hébergement qui ne sert que
des fichiers (`index.html`, CSS, JS) affichera une page vide ou non stylée.

### Render — en un clic (recommandé, gratuit)

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/businesscongoinfo-star/school-net-academy)

1. Cliquez sur le bouton ci-dessus (ou *New → Blueprint* sur [render.com](https://render.com) et
   sélectionnez le dépôt `businesscongoinfo-star/school-net-academy`).
2. Render lit `render.yaml`, compile (`npm ci && npm run build`) et démarre (`npm start`).
3. Vous obtenez une URL publique du type `https://school-net-academy.onrender.com`.

Notes :

- **Aucune donnée fictive** : la base démarre vide (`NODE_ENV=production`), l'établissement se
  crée depuis `/inscription`.
- Sur le **plan gratuit**, le disque est éphémère : les données sont conservées dans un
  instantané Supabase, avec un identifiant distinct de celui de Vercel (`SNAPSHOT_ID=render`)
  pour que les deux déploiements ne partagent jamais leur état. Avec un disque persistant
  (plan payant), décommentez le bloc `disk` et supprimez les variables `SUPABASE_*`.
- Le plan gratuit met le service en veille après 15 minutes d'inactivité : le premier
  chargement peut prendre 30 à 60 secondes.
- Guide complet : [`docs/DEPLOIEMENT_RENDER.md`](docs/DEPLOIEMENT_RENDER.md).

### Railway / Fly.io / VPS — via Docker

Un `Dockerfile` de production est fourni (Node 22, build de la SPA, base dans `/data`) :

```bash
docker build -t school-net-academy .
docker run -p 3000:3000 -v $(pwd)/data:/data school-net-academy
```

Railway détecte le `Dockerfile` automatiquement (un `Procfile` `web: npm start` est aussi fourni
pour Scalingo/Heroku) ; sur Fly.io : `fly launch` puis `fly volumes create data --size 1` et montez
le volume sur `/data`.

### Serveur classique

```bash
npm ci
npm run build
DB_FILE=/var/lib/school-net/school-net.db PORT=3000 npm start
```

Variables d'environnement utiles : `PORT`, `DB_FILE` (chemin de la base), `SEED=force`
(régénère le jeu de données de test au démarrage, jamais actif en production), `MODULES_ENFORCE=1` (application stricte
des plans sur les modules).

**Paiements en ligne (module 2)** — Monerails est l'unique prestataire en ligne ;
les paiements manuels de l'école restent disponibles. Les clés se configurent dans
Plateforme → Intégrations → Paiements, ou via `MONERAILS_API_KEY`,
`MONERAILS_WEBHOOK_SECRET` et `MONERAILS_BASE_URL`. Pour les tests uniquement,
`MONERAILS_ALLOW_SIMULATE=1` autorise une confirmation de simulation même avec une clé.
Détails : `docs/MODULE_2_PAIEMENTS.md`.

### Vercel — déployé en production

L'application tourne sur Vercel en **serverless** : <https://school-net-academy.vercel.app>

- `vercel.json` : `npm ci` → `npm run build` (Vite) → sortie `web/dist`, rewrite SPA vers
  `index.html` (les routes `/app/...` fonctionnent au rechargement).
- **Une seule fonction serverless** : `api/index.js`, montée sur `/api`. Vercel ne sait pas
  router `/api/auth/login` vers un `api/[...path].js` (les fichiers « catch-all » ne sont pas
  reconnus hors Next.js) : la réécriture `{ "source": "/api/(.+)", "destination": "/api?__p=$1" }`
  amène tous les chemins imbriqués à la fonction, et `server/app.js` reconstitue l'URL d'origine
  (`req.url`) avant les routeurs Express. Les paramètres de requête sont conservés.
  ⚠️ Ne pas remettre d'ancres (`^…$`) dans `source` : Vercel les échappe littéralement.
- Toute requête `/api/*` est donc traitée par l'application Express exportée depuis
  `server/app.js` (le même code que le serveur Node, sans `listen`).
- Diagnostic en production : `GET /api/health` (vivacité) et `GET /api/diagnostics` (base,
  empreinte des mots de passe, signature de session, journal des 40 derniers appels d'API).
- **Sessions sans état** : sur Vercel, `SESSION_MODE=stateless` signe le cookie avec
  `SESSION_SECRET` (HMAC-SHA256). Le jeton est donc valide sur toutes les instances, même si
  chacune recrée sa base SQLite.
- Variables d'environnement du projet : `SESSION_MODE=stateless`, `SESSION_SECRET` (secret),
  `DB_FILE=/tmp/school-net.db`.
- Redéploiement : `git push` sur la branche, ou depuis le tableau de bord Vercel.

#### Automatisation des absences

Le cron Vercel appelle `/api/cron/attendance` chaque minute; le plan Vercel utilisé doit autoriser cette fréquence (sinon, utilisez le planificateur Node/Render). Définissez `CRON_SECRET` dans les variables d’environnement Vercel (ou `ATTENDANCE_CRON_SECRET`) pour que l’appel Bearer soit autorisé. Le processus Node/Render exécute aussi le même travail toutes les minutes. Si les deux déploiements doivent traiter **les mêmes données**, ils doivent utiliser le même projet Supabase et le même `SNAPSHOT_ID`, avec la migration Supabase du bail `app_locks` appliquée; le bail partagé et les marqueurs rendent le traitement idempotent. Avec des instantanés différents, les déploiements sont des environnements indépendants. Sans persistance partagée, ne comptez pas sur le cron Vercel pour traiter les données du serveur Render.

#### Reprise des courriels non livrés

`/api/cron/mail` utilise le même `CRON_SECRET` et tourne chaque minute sur Vercel; le plan doit autoriser cette fréquence. Le serveur Node (Render) reprend aussi sa file chaque minute. Si les deux exécutent sur le même instantané Supabase, la migration du bail partagé `app_locks` doit être appliquée. Les erreurs temporaires sont retentées avec un délai progressif, jusqu’à huit tentatives automatiques. Les refus permanents et les messages sans contenu conservé restent visibles en échec et peuvent demander une nouvelle action manuelle. Le contenu ordinaire est conservé au plus 30 jours; les codes et liens d’authentification ne sont jamais archivés pour être renvoyés et doivent être régénérés après un échec. Une réponse positive du fournisseur signifie qu’il a accepté l’envoi, pas que le message est arrivé dans la boîte de réception.

**Limite connue** : le système de fichiers serverless est éphémère et propre à chaque instance.
La base SQLite est donc recréée (vide en production, ou remplie avec le jeu de test local) à chaque
démarrage à froid, et les écritures peuvent ne pas être conservées d'une instance à l'autre. Pour une
persistance réelle en production, brancher une base managée (Turso/libSQL, Neon/Postgres, Supabase)
via la même couche `server/db.js`, ou déployer sur un serveur Node avec volume (`render.yaml`,
`Dockerfile` fournis).

## Sécurité

- Mots de passe hachés avec `scrypt` + sel unique ; jamais renvoyés par l'API.
- Sessions stockées en base, révocables, cookie `HttpOnly`, `SameSite=Lax`.
- Limitation des tentatives de connexion (8 essais / 5 minutes par e-mail).
- **Double authentification (2FA TOTP, RFC 6238)** disponible pour tous les comptes :
  QR code à scanner dans Google Authenticator / Authy / 1Password, `server/totp.js`
  implémente HOTP/TOTP sans dépendance externe. Activation dans **Paramètres → Sécurité**.
- **Codes de secours** : 10 codes à usage unique générés à l'activation, stockés hachés
  (SHA-256) et utilisables à la place du code à 6 chiffres. Régénération possible avec
  le mot de passe du compte ; fichier `.txt` téléchargeable pour conservation hors ligne.
- **Connexion sans code e-mail obligatoire** : le mot de passe ouvre directement
  la session. Si la 2FA TOTP est activée, un ticket signé valable 5 minutes est
  demandé et la session n'est créée qu'après validation du TOTP ou d'un code de secours.
- **Révocation globale** : chaque compte porte une `session_epoch` ; `POST /api/auth/sessions/revoke-all`
  invalide instantanément tous les autres jetons (appareil perdu, fuite de cookie).
- **Journal des connexions** : table `login_events` (succès, échec, étape 2FA, IP, agent),
  consultable dans Paramètres → Sécurité (`GET /api/auth/logins`).
- **Alertes de sécurité par e-mail** à l'activation/désactivation de la 2FA (jamais bloquantes).
- Autorisations vérifiées **côté serveur** pour chaque écriture, pas uniquement dans l'UI.
- Portée parent appliquée dans toutes les requêtes (SQL), y compris le fil d'activité.
- Toutes les requêtes SQL sont paramétrées ; validation systématique des entrées via Zod.
- Les secrets ne sont pas exposés : la configuration se fait par variables
  d'environnement (`PORT`, `DATA_DIR`, `DB_FILE`).

## Information des familles

Chaque action de l'école concernant un élève prévient le tuteur **par e-mail**
(en plus de la notification dans l'espace parent et, quand c'est urgent, du SMS) :
inscription, modification de fiche ou de classe, changement de statut, note saisie
ou corrigée, absence / retard / correction de présence, pointage par carte,
émission de carte scolaire, badge NFC, emprunt et retour de bibliothèque,
emploi du temps (ajout, modification, annulation), cours en ligne publié,
paiements, reçus, factures et relances, décisions d'admission.

- Point d'entrée unique : `notifyStudent()` et `notifyClassParents()` dans
  `server/notify.js` → `notifyGuardian()` (`server/platform.js`).
- Destinataires résolus automatiquement : compte parent rattaché, compte portant
  l'e-mail du tuteur, e-mail saisi sur la fiche élève — chaque adresse reçoit un
  message personnalisé (nom de l'élève, classe, établissement).
- Aucune famille ne reçoit les informations d'une autre : le repli « compte parent
  générique » ne s'applique qu'aux établissements n'ayant **qu'un seul** compte parent.
- Un échec d'envoi ne bloque jamais l'action métier ; le message reste dans
  `email_outbox` avec son motif et peut être relancé.
- L'école garde la trace de tout : fiche élève → onglet **Famille**
  (`GET /api/students/:id/family-notifications`).

## Site public éditable (CMS)

Toutes les informations affichées sur la page d'accueil publique sont pilotées par la
table `site_content` (aucune modification de code, aucun redéploiement) :

- `hero` : badge, accroche, titre, sous-titre, boutons, notes de réassurance ;
- `stats` : jusqu'à 6 chiffres clés (valeur + libellé) ;
- `pricing` : titre, sous-titre, note et 1 à 5 offres (nom, accroche, prix, mise en avant, avantages) ;
- `contact` : e-mail, téléphone, horaires, adresse, texte d'accompagnement ;
- `banner` : bandeau d'annonce (activation, texte, lien, libellé du lien).

L'édition se fait dans **`/plateforme` → onglet « Site public »**, réservé aux rôles
plateforme `owner`, `manager` et `marketing` (`PUT /api/platform/content`, réinitialisation
par section via `POST /api/platform/content/reset`). La page publique lit `GET /api/content`
(60 s de cache) et retombe automatiquement sur les textes par défaut si une section est vide.

---

## Persistance et inscriptions réelles

Sur Vercel, la base SQLite est éphémère : un instantané est conservé dans
Supabase et restauré au démarrage de chaque instance. Les règles qui protègent
les données réelles (pas de semis en production, pas d'écrasement d'une version
plus récente, publication avant réponse des écritures critiques) sont décrites
dans [`docs/PERSISTANCE_ET_INSCRIPTION.md`](docs/PERSISTANCE_ET_INSCRIPTION.md).

## Jeu de données de test (local uniquement)

Le script `server/seed.js` génère un établissement cohérent et déterministe, **jamais chargé
en production** (voir `demoSeedAllowed()` dans `server/demo.js`) :

- 190 élèves répartis dans 9 classes (6ème à Terminale) avec tuteurs, adresses
  et coordonnées congolaises réalistes ;
- 12 enseignants, 9 classes avec titulaires et salles ;
- 760+ paiements sur 6 mois (Mobile Money, espèces, virement, chèque) avec échéances
  passées, en attente et à venir ;
- 18 demandes d'inscription à différents stades du parcours ;
- notes du trimestre en cours et du trimestre précédent, avec coefficients ;
- 10 cours en ligne (publiés, brouillons, archivé) et 7 annonces ;
- **4 facultés** (FST, FLSH, FDSP, FSEG), **8 filières** (Licence et Master) et **210 unités
  d'enseignement** — maquettes complètes : 30 UE / 180 crédits en Licence, 20 UE / 120 crédits en
  Master, avec semestres, volumes horaires et enseignants affectés ;
- **48 étudiants** répartis en L1→M2 avec matricules `UNI-…` ;
- **emploi du temps** : séances pour les 9 classes et les 8 filières (Cours, TD, TP) ;
- **bibliothèque** : 18 ouvrages, 20 prêts (en cours, rendus, en retard) ;
- **présences** : pointages sur les 10 derniers jours ouvrés, élèves et étudiants ;
- un compte parent rattaché à deux élèves.

Régénérer les données : `npm run seed:reset` (le serveur doit être redémarré ensuite).

---

## Notes techniques

- SQLite est fourni par le module natif `node:sqlite` (Node ≥ 22.5) : aucun build natif.
  Node affiche un avertissement `ExperimentalWarning`, sans impact sur le fonctionnement.
- En production, la base peut être déplacée ou remplacée : toutes les requêtes sont
  centralisées dans `server/db.js` et `server/routes/*`.
- Pour un hébergement multi-instances, remplacer la base fichier par PostgreSQL et le
  stockage de sessions par un magasin partagé (Redis). Le reste de l'application est
  inchangé.
- L'ancien `index.html` statique du dépôt a été remplacé par l'application React,
  qui reprend l'intégralité de ses contenus (accueil, chiffres, inscription, contact).
