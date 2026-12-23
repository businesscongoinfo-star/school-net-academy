# Accès parent automatique et configuration des e-mails

Deux mécanismes livrés ensemble : **l'inscription d'un élève ouvre l'espace de ses parents**, et
**les e-mails transactionnels peuvent passer par un relais à faible coût**, après configuration d'un
expéditeur accepté par le fournisseur. Un statut `envoye` signifie que le relais a accepté la demande,
pas que le message est arrivé en boîte; quotas, filtres anti-spam et règles du fournisseur s'appliquent.

## 1. Qui reçoit quelles notifications ?

- Les événements propres à un élève (pointage **présent / absent / retard / excusé**, correction ou suppression du pointage, paiement confirmé ou remboursé, note, inscription et changements importants de fiche) partent à l’adresse du tuteur enregistrée. Si un compte parent est rattaché, son adresse est ajoutée sans créer de doublon.
- Pour chaque changement de pointage, l’e-mail est aussi envoyé à la direction de l’établissement et aux enseignants actifs affectés à la classe (titulaire et emploi du temps) ou au programme de l’élève. Ils voient l’élève, la classe, la date et le statut. Les enseignants non affectés ne reçoivent pas l’e-mail nominatif; un rôle financier sans droit d’accès aux présences en est exclu.
- La super-administration de la plateforme reçoit également un e-mail distinct pour chaque pointage individuel — présent, absent, retard, excusé, correction ou suppression — avec l’établissement, l’élève, le statut, la date et la séance. Les destinataires sont les adresses configurées (`SUPERADMIN_EMAIL`, alias) et les comptes propriétaires actifs de la plateforme; cette alerte ne remplace pas les e-mails de la famille ni du personnel concerné.
- Les comptes étudiants d’une université reçoivent aussi leurs propres messages (notes, paiements, retards de frais et annonces qui les concernent); leurs parents conservent la notification familiale.
- Les paiements, reçus et remboursements restent réservés à la famille et aux rôles financiers; les enseignants sans rôle financier ne les reçoivent pas. Les autres membres du personnel reçoivent les alertes prévues par leur rôle; le job d’absences automatiques conserve également un résumé interne dans l’application.
- « Tout le monde » ne reçoit donc pas le dossier de chaque enfant. Un destinataire doit avoir une adresse réelle et valide; les alias techniques `*.invalid` ne sont jamais envoyés.

Les e-mails sont mis dans `email_outbox`. Sans fournisseur prêt, un message ordinaire reste en attente; le worker Node sur Render tente de vider la file chaque minute dès qu’un canal est configuré. `envoye` signifie que le fournisseur a accepté la requête, pas que le destinataire l’a effectivement reçue. Il faut un test vers une boîte que vous contrôlez et vérifier les journaux du fournisseur avant de conclure à la livraison.

## 2. L'accès parent s'ouvre à l'inscription

| Moment | Ce qui se passe |
| --- | --- |
| `POST /api/students` (inscription) | Le compte parent est créé avec l'e-mail du tuteur, un mot de passe provisoire (`sna-xxxxxxxx`) est affiché **une seule fois** à la direction et un e-mail est tenté au tuteur. L'élève est rattaché (`students.guardian_user_id`); le statut du relais ne garantit pas la réception. |
| Modification de la fiche (`PATCH`) | Si l'e-mail du tuteur est ajouté ou corrigé, l'accès s'ouvre (ou se rattache) automatiquement. |
| Import CSV / conversion d'une admission | Chaque élève importé ou converti ouvre l'accès de sa famille ; une tentative d'e-mail est faite pour les lots ≤ 50 (au-delà, les identifiants restent consultables depuis « Nouveau mot de passe »). Un échec doit être traité depuis l'interface, sans supposer que le message a été reçu. |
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

## 3. Options e-mail sans domaine (avec quotas fournisseur)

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

Quota publié par Google : **100 destinataires/jour** avec un compte Gmail gratuit, **1 500** avec Google Workspace; il peut évoluer et s'applique à la boîte utilisée. Au dépassement, les messages sont signalés en échec/en attente selon l'erreur, pas garantis livrés. Le secours Brevo automatique doit être activé explicitement et ne se déclenche que sur l'erreur exacte de quota Apps Script; une URL privée, une panne réseau ou une autre erreur ne le déclenche pas. Aucune carte bancaire ni domaine à acheter pour le relais lui-même.

### Brevo en alternative au relais Google

Il arrive qu'un compte Google n'autorise pas « Qui a accès : **Tout le monde** » sur une
application web (politique d'établissement, déploiement resté privé). Dans ce cas, sélectionnez
Brevo comme fournisseur principal : ce n'est pas une bascule automatique depuis un relais privé.
Un secours automatique Brevo peut aussi être activé, mais uniquement pour l'erreur exacte de quota
journalier Apps Script décrite ci-dessus. Brevo ne demande pas de domaine, mais exige un expéditeur
confirmé et applique ses propres quotas et règles :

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
- **Resend** : conservé pour compatibilité, mais il exige un expéditeur autorisé par le compte.
  L'adresse par défaut `@school-net-academy.com` n'est pas exploitable tant que son domaine n'est pas
  enregistré et vérifié. L'application cherche d'abord un autre domaine vérifié dans le compte Resend,
  puis un expéditeur de secours explicitement configuré; sans expéditeur autorisé, l'envoi échoue.
  L'adresse de test `onboarding@resend.dev` est limitée à la boîte du propriétaire de la clé et n'est
  jamais utilisée pour envoyer aux familles, ni comme expéditeur de secours.

### Suivi des envois et confidentialité

Chaque tentative est inscrite dans `email_outbox` (`en_attente` / `envoye` / `echec`). Le contenu des
messages ordinaires est conservé au maximum 30 jours pour permettre une reprise; les identifiants,
codes et liens sensibles ne sont jamais stockés en clair et doivent être régénérés après un échec.
Un statut `envoye` signifie que le relais/fournisseur a accepté le message, pas qu'il est arrivé dans
la boîte. Après correction du fournisseur ou de l'expéditeur, les messages non sensibles en échec
peuvent être relancés depuis l'administration.
