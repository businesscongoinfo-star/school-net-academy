# Notifications automatiques

> Module livré le 2026-12-09 · `server/notify.js` · canaux : in-app, e-mail (Resend/SMTP), SMS

Principe : **chaque action importante prévient les bonnes personnes**, sans jamais
bloquer l'action métier (paiement, note, inscription…). Si un fournisseur est
indisponible, l'opération réussit quand même ; le message reste en file et peut
être relancé.

## 1. Qui est notifié, par quoi

| Action | Parents / tuteurs | Enseignants | Direction |
| --- | --- | --- | --- |
| Élève inscrit (fiche ou import) | in-app + **e-mail** + SMS | — | in-app |
| Élève modifié (classe, statut, coordonnées) | in-app + **e-mail** | — | — |
| Fiche élève retirée | in-app + **e-mail** + SMS | — | — |
| Paiement, reçu, facture, relance | in-app + e-mail + SMS | — | in-app |
| Note saisie, modifiée | in-app + e-mail | — | — |
| Absence / retard pointé, présence corrigée | in-app + e-mail + SMS | — | — |
| Pointage carte (arrivée, retard, sortie) | **e-mail** + SMS + in-app | — | — |
| Carte scolaire émise / réémise | in-app + **e-mail** + SMS | — | — |
| Badge NFC associé / retiré | in-app + **e-mail** | — | — |
| Emprunt de bibliothèque, retour, retard | in-app + **e-mail** | — | — |
| Emploi du temps : séance ajoutée, modifiée, annulée | in-app + **e-mail** (toutes les familles de la classe) | — | — |
| Cours en ligne publié | in-app + **e-mail** (familles du niveau) | in-app + e-mail + SMS | in-app |
| Annonce publiée | in-app (+ e-mail si audience parents) | in-app + e-mail | in-app + e-mail |
| Dossier d'admission reçu | e-mail + SMS de confirmation | — | in-app + e-mail |
| Ticket d'assistance ouvert par l'école | — | — | in-app |
| Réponse / changement d'état d'un ticket | in-app + **e-mail** (direction) | — | — |
| Admission acceptée / refusée / inscrite | e-mail + SMS | — | — |
| Fiche enseignant créée | — | e-mail + SMS (matricule) | — |
| Statut enseignant modifié (congé, départ, retour) | — | e-mail + SMS | — |

Tout passe par un point unique, `notifyStudent()` / `notifyClassParents()` de
`server/notify.js` → `notifyGuardian()` (`server/platform.js`), qui résout les
destinataires (compte parent rattaché, compte portant l'e-mail du tuteur, e-mail
de la fiche élève) et envoie **l'e-mail à chaque adresse connue**, dédoublonnée.

Trois règles de sobriété :
- **Pas de SMS sur les notes** (non urgent, coût) : in-app + e-mail suffisent.
- Un statut de présence **déjà enregistré** ne génère pas de seconde notification.
- Les notifications internes de démonstration (parent générique) sont limitées aux
  établissements qui n'ont **qu'un seul compte parent** : aucune famille ne reçoit
  jamais les informations d'une autre.

## 2. Canaux

| Canal | Configuration | Sans configuration |
| --- | --- | --- |
| **In-app** | toujours actif (table `notifications`) | — |
| **E-mail** | `RESEND_API_KEY` (+ `MAIL_FROM`) ou SMTP, ou l'écran `/plateforme` → Intégrations | messages mis en file `en_attente`, visibles dans la console |
| **SMS** | passerelle choisie dans `/plateforme` → Journal SMS : **Brevo** (clé API v3 + expéditeur), **eSMS Africa** (clé API sandbox/live + expéditeur), HTTP JSON (`SMS_API_URL` + `SMS_API_KEY`), **Twilio** (Account SID + Auth Token), **Africa's Talking** (utilisateur + clé) ou téléphone Android | journalisés `simule` dans `sms_outbox` |

### eSMS Africa

- Configuration dans `/plateforme` → Journal SMS : sélectionner **eSMS Africa**, saisir une clé `esms_test_…` ou `esms_live_…`, puis l'identifiant d'expéditeur alphanumérique approuvé par le fournisseur. La clé est conservée côté serveur et seule son empreinte est renvoyée à l'interface.
- Envoi : `POST https://sms.esmsafrica.io/api/messages/send` avec `Authorization: Bearer …` et `{ to, text, sender_id }`. Une clé de test est traitée comme **simulée** dans le journal; elle ne livre pas le SMS.
- **Vérifier connexion et route +242 (sans envoi)** effectue seulement un `GET /api/routes` authentifié. Cela ne contacte aucun numéro ni ne débite de crédit. Le statut retourné par le compte eSMS prévaut sur les annonces générales de couverture; l'expéditeur doit aussi être autorisé pour la destination.
- Les numéros sont envoyés au format E.164 : `+242…` pour le Congo-Brazzaville et `+243…` pour la République démocratique du Congo. Le préfixe local congolais de 9 chiffres reste normalisé en `+242` par défaut; un numéro `+243` déjà international est conservé.
- Les paramètres serveur peuvent aussi utiliser `SMS_PROVIDER=esmsafrica` et `ESMS_SMS_API_KEY` (ou `ESMS_API_KEY`). N'enregistrez jamais une clé dans les journaux, le code client ou les commits.

### Reprise et relance

- Les numéros sont **normalisés** au format international (`+242…` par défaut au Congo).
- Une erreur passagère du fournisseur (429, 5xx, réseau) est **retentée une fois**,
  pour l'e-mail comme pour le SMS.
- Le contenu envoyé est conservé : un message en échec peut être **relancé tel quel**
  depuis l'administration (`POST /api/platform/emails/:id/retry`,
  `POST /api/platform/sms/:id/retry`) ou **en lot** (`…/emails/retry-failed`,
  `…/sms/retry-failed`). Les compteurs et la cause de l'échec sont affichés.
- `POST /api/platform/integration/sms/test` envoie un SMS de contrôle et renvoie la
  latence et l'erreur exacte du fournisseur : plus de « ça devrait marcher ».

## 3. API interne

`server/notify.js` expose :

- `notifyStaff({ schoolId, roles, title, body, kind, link, excludeUserId, email })`
- `notifyTeacher(teacherRow, { title, body, sms })`
- `notifyApplicant(admissionRow, { title, body, sms })`
- `notifyAnnouncement({ announcement, schoolId, excludeUserId })`
- `notifyGrade`, `notifyAttendance`, `notifyCoursePublished`
- `emailTo({ to, name, title, body, ctaPath })` — e-mail au gabarit de la plateforme

Les envois sont « best-effort » (`void … .catch()`), jamais dans le chemin critique.

## 4. Vérification

Six contrôles d'audit couvrent la matrice (`node scripts/audit.mjs`) :

1. Note saisie → tuteur notifié (in-app)
2. Absence → SMS journalisé + notification de présence
3. Annonce publiée → enseignants **et** parents
4. Nouvel enseignant → e-mail + SMS de bienvenue
5. Cours publié → enseignant notifié
6. Admission acceptée → e-mail et SMS au tuteur

Contrôle manuel : `/plateforme` → *Intégrations* affiche le fournisseur e-mail, son
état, les compteurs (envoyés / en file / échecs) et le bouton **Tester l'envoi**.

## 5. Bonnes pratiques

- Vérifier le domaine expéditeur chez Resend (`resend.com/domains`) avant la
  production : sans domaine validé, Resend refuse l'envoi (403) et le message
  reste en échec avec le motif visible dans la console.
- **Sans domaine, passer par un relais SMTP** : Gmail (mot de passe
  d'application de 16 caractères, `smtp.gmail.com:587`) ou Brevo (adresse
  d'expédition vérifiée, `smtp-relay.brevo.com:587`, 300 e-mails/jour). Les deux
  sont gratuits et acceptent un expéditeur sans domaine — l'adresse saisie doit
  être celle du compte utilisé.
- Le bouton **Vérifier la connexion** (`POST /api/platform/integration/mail/verify`)
  teste la connexion et l'authentification **sans envoyer d'e-mail**, puis traduit
  les codes SMTP en conseils (`535` → mot de passe d'application, `ETIMEDOUT` →
  port/réseau, etc.). Les espaces du mot de passe d'application Google sont
  retirés automatiquement.
- Sans expéditeur exploitable, `/auth/forgot` ne reste pas muet : la demande est
  enregistrée dans `access_requests` et traitée depuis `/plateforme`
  (lien 24 h ou mot de passe temporaire).
- Les SMS sont facturés par le fournisseur : privilégier absence, paiement et
  admission, déjà ciblés par conception.
- Chaque notification part vers **une seule école** : le cloisonnement est
  appliqué à la source (`school_id` / `tenant_id`).

## 5. Journal des envois à la famille

La fiche élève de l'espace école contient un onglet **« Famille »** :
destinataires connus, e-mails réellement transmis (statut, horodatage, erreur
éventuelle) et notifications reçues dans l'espace parent.
API : `GET /api/students/:id/family-notifications`.
