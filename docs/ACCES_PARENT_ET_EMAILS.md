# Accès parent automatique et e-mails gratuits

Deux mécanismes livrés ensemble : **l'inscription d'un élève ouvre l'espace de ses parents**, et
**les e-mails partent sans fournisseur payant**, à tout moment.

## 1. L'accès parent s'ouvre à l'inscription

| Moment | Ce qui se passe |
| --- | --- |
| `POST /api/students` (inscription) | Le compte parent est créé avec l'e-mail du tuteur, un mot de passe provisoire (`sna-xxxxxxxx`) est affiché **une seule fois** à la direction et envoyé au tuteur. L'élève est rattaché (`students.guardian_user_id`). |
| Modification de la fiche (`PATCH`) | Si l'e-mail du tuteur est ajouté ou corrigé, l'accès s'ouvre (ou se rattache) automatiquement. |
| Import CSV / conversion d'une admission | Chaque élève importé ou converti ouvre l'accès de sa famille ; les identifiants partent par e-mail pour les lots ≤ 50 (au-delà, ils restent consultables depuis « Nouveau mot de passe »). |
| `POST /api/students/:id/parent-access` | Ouvre l'accès, le rattache, ou régénère un mot de passe (`{ "reset": true }`). |

Le parent se connecte sur `/connexion`, arrive sur **Mes enfants** et voit pour chaque élève :
scolarité, paiements et reste à payer, notes, absences.

Règles de sécurité :

- un mot de passe existant n'est **jamais** écrasé sans `reset: true` ;
- une adresse déjà utilisée par un compte du personnel n'est pas détournée (message explicite) ;
- le rattachement reste limité à la même école et à la même adresse ;
- un seul compte par famille : les frères et sœurs saisis avec le même e-mail sont rattachés au même parent.

Dans l'application : fiche élève → onglet **Famille** → carte **Accès parent** (état du compte,
ouverture de l'accès, nouveau mot de passe, copie du message prêt à envoyer par WhatsApp).

## 2. Des e-mails gratuits, sans Resend ni domaine

### Pourquoi pas le SMTP seul ?

Les offres d'hébergement gratuites (Render, par exemple depuis le 26 septembre 2025) **bloquent les
ports 25, 465 et 587**. Un relais SMTP, même avec un mot de passe d'application Gmail valide, ne peut
donc pas y fonctionner. Seul le **port 443 (HTTPS)** reste ouvert.

### Le relais maison (recommandé)

Une passerelle de 25 lignes, hébergée chez Google (Apps Script), reçoit un `POST` HTTPS et envoie le
message depuis la boîte Gmail de l'établissement.

1. **script.google.com** → *Nouveau projet*.
2. Coller le script (bouton **Copier le script** dans *Console → Intégrations → E-mails → Relais maison*).
3. Remplacer la constante `SECRET` par une phrase longue et unique.
4. *Déployer* → *Nouvelle version* → **Application web** :
   - *Exécuter en tant que* : **moi**
   - *Qui a accès* : **tout le monde**
5. Copier l'URL terminée par `/exec`.
6. Dans l'application : *Console → Intégrations → E-mails* → **Relais maison**, coller l'URL et le
   secret, **Enregistrer**, puis **Envoyer un test**.

Quota : **100 destinataires/jour** avec un compte Gmail gratuit, **1 500** avec Google Workspace.
Aucune carte bancaire, aucun domaine à acheter, aucune vérification DNS.

### La solution de repli : Brevo (si Google refuse le partage public)

Il arrive qu'un compte Google n'autorise pas « Qui a accès : **Tout le monde** » sur une
application web (politique d'établissement, déploiement resté privé). Dans ce cas, Brevo prend le
relais — toujours sans domaine et sans carte bancaire :

1. Créer un compte gratuit sur **brevo.com** (300 messages/jour).
2. **Vérifier votre numéro de téléphone** : une bannière l'exige avant le premier envoi
   (« Vous devez vérifier votre téléphone avant d'envoyer »).
3. *Expéditeurs* → *Ajouter un expéditeur* : votre adresse Gmail, puis **cliquer sur le lien de
   confirmation** reçu par e-mail.
4. *SMTP & API* → *Clés API* → copier la clé (`xkeysib-…`).
5. Dans l'application : *Console → Intégrations → E-mails* → fournisseur **Brevo**, adresse
   d'expédition **exactement** celle confirmée, coller la clé, puis **Envoyer un test**.

L'envoi passe en HTTPS (443) : les ports SMTP bloqués par l'hébergement gratuit ne gênent pas.

L'application utilise l'API **transactionnelle** (`POST /v3/smtp/email`), et non l'API des campagnes
marketing : chaque message part individuellement à un destinataire. Variable d'environnement
équivalente : `BREVO_API_KEY`.

### Vérifier le relais sans envoyer d'e-mail

Le script répond en `GET` par `{"ok":true,"service":"relais e-mail School Net Academy"}`.
Ouvrez l'URL `/exec` dans une **fenêtre de navigation privée** :

- ce texte brut s'affiche → le déploiement est public, l'envoi fonctionnera ;
- une **page de connexion Google** s'affiche → *Déployer → Gérer les déployements → ✏️* sur la
  ligne du déploiement, *Qui a accès : **Tout le monde***, puis *Déployer*. L'URL ne change pas,
  et modifier un déploiement existant ne crée pas de nouvelle adresse.

Depuis le serveur lui-même (ce que voit réellement l'application) :

```bash
curl -s "https://<votre-domaine>/api/health?relay=1" | jq .relayProbe
```

`relayProbe` distingue les trois échecs : relais **injoignable**, **page de connexion Google**
(`loginPage: true`), ou **réponse inattendue**. Sans `?relay=1`, la sonde n'est pas appelée :
la surveillance de santé ne dépend jamais d'un service externe.

Variables d'environnement équivalentes :

```bash
MAIL_RELAY_URL=https://script.google.com/macros/s/AKfy…/exec
MAIL_RELAY_SECRET=une-phrase-longue-et-unique
```

### Ce qui reste possible en secours

- **SMTP** (`smtp.gmail.com:587`, `smtp-relay.brevo.com:587`…) : utile sur un hébergement payant qui
  autorise les ports SMTP, ou en local. Sur une offre gratuite, la connexion est coupée par
  l'hébergeur, pas par vos identifiants.
- **Resend** : conservé pour compatibilité, mais il exige un domaine vérifié. Le domaine
  `school-net-academy.com` n'existe pas dans le DNS : tout expéditeur `@school-net-academy.com` y est
  refusé.

### Aucun e-mail n'est jamais perdu

Tout message est écrit dans `email_outbox` (`en_attente` / `envoye` / `echec`) avec son contenu. Dès
qu'un canal devient actif, la file se vide ; sinon les identifiants restent affichés dans
l'application et copiables en un clic.
