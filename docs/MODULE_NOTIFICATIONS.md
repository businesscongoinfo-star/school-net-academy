# Notifications automatiques

> Référence : `server/notify.js` · canaux : in-app, e-mail et SMS

Principe : **chaque action importante tente de prévenir les bonnes personnes**, sans
bloquer l'action métier (paiement, note, inscription…). Un e-mail accepté par le
fournisseur n'est pas une preuve de réception : domaine non vérifié, quota, adresse
incorrecte ou filtre anti-spam peuvent empêcher l'arrivée. Les e-mails ordinaires
peuvent être mis en file et relancés pendant au plus 30 jours; les liens et
identifiants sensibles ne sont pas conservés et doivent être régénérés après un échec.

## 1. Qui est notifié, par quoi

| Action | Parents / tuteurs | Étudiants (si adresse/compte) | Enseignants | Direction |
| --- | --- | --- | --- | --- |
| Élève inscrit (fiche ou import) | in-app + e-mail tenté + SMS | — | — | in-app |
| Élève modifié (classe, statut, coordonnées) | in-app + e-mail tenté | — | — | — |
| Fiche élève retirée | in-app + e-mail tenté + SMS | — | — | — |
| Paiement, reçu, facture, relance | in-app + e-mail + SMS selon le canal | e-mail; in-app si compte étudiant actif (SMS si activé, sauf relance automatique) | — | in-app |
| Note saisie, modifiée | in-app + e-mail | e-mail; in-app si compte étudiant actif | — | — |
| Absence / retard pointé, présence corrigée | in-app + e-mail + SMS selon le canal | e-mail; in-app si compte étudiant actif (SMS si activé) | — | — |
| Pointage carte (arrivée, retard, sortie) | e-mail + SMS + in-app | e-mail; in-app si compte actif | — | — |
| Carte scolaire émise / réémise | in-app + e-mail + SMS | — | — | — |
| Badge NFC associé / retiré | in-app + e-mail | — | — | — |
| Emprunt de bibliothèque, retour, retard | in-app + e-mail | e-mail; in-app si compte étudiant actif | — | — |
| Emploi du temps : séance ajoutée, modifiée, annulée | in-app + e-mail (familles concernées) | e-mail; in-app si compte étudiant actif | — | — |
| Cours en ligne publié | in-app + e-mail (familles du niveau) | e-mail; in-app si compte étudiant actif | in-app + e-mail + SMS | in-app |
| Annonce publiée | in-app/e-mail selon l'audience | in-app si compte; e-mail si audience élèves et adresse réelle | in-app/e-mail si audience enseignants/tous | in-app/e-mail si audience tous |
| Dossier d'admission reçu | e-mail + SMS de confirmation | — | — | in-app + e-mail |
| Ticket d'assistance ouvert par l'école | — | — | — | in-app |
| Réponse / changement d'état d'un ticket | in-app + e-mail (direction) | — | — | in-app + e-mail |
| Admission acceptée / refusée / inscrite | e-mail + SMS | — | — | — |
| Fiche enseignant créée | — | — | e-mail + SMS (matricule) | — |
| Statut enseignant modifié (congé, départ, retour) | — | — | e-mail + SMS | — |

**Présences :** en plus de la famille et du personnel de l’établissement concerné, la
super-administration reçoit un e-mail individuel pour chaque événement transmis par
`notifyAttendance()` — présent, absent, retard, excusé, correction ou suppression. Le
message inclut l’établissement, l’élève, le statut, la date et la séance. Cela ne change
pas les destinataires des paiements et reçus : famille et rôles financiers, pas les
enseignants non affectés.

`notifyStudent()` / `notifyClassParents()` de `server/notify.js` délèguent à
`notifyGuardian()` (`server/platform.js`) pour résoudre les destinataires familiaux.
Pour une fiche universitaire, une adresse d'étudiant est aussi notifiée; l'in-app
requiert un compte étudiant actif lié. Les annonces ciblent séparément les rôles
choisis. Les e-mails sont tentés aux adresses valides connues et dédoublonnées; le
statut d'acceptation reste distinct de la réception en boîte.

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
| **E-mail** | Relais HTTPS, Brevo, Resend avec expéditeur autorisé, ou SMTP si les ports sont ouverts | e-mails ordinaires mis en file `en_attente`; codes/liens sensibles non conservés et à régénérer |
| **SMS** | passerelle choisie dans `/plateforme` → Journal SMS : **Brevo** (clé API v3 + expéditeur), **eSMS Africa** (clé API sandbox/live + expéditeur), HTTP JSON (`SMS_API_URL` + `SMS_API_KEY`), **Twilio** (Account SID + Auth Token), **Africa's Talking** (utilisateur + clé) ou téléphone Android | journalisés `simule` dans `sms_outbox` |

Avec Resend, un expéditeur valide au format ne suffit pas : le domaine doit être
vérifié dans le compte. L'application essaie un domaine vérifié disponible; sinon,
seul un expéditeur de secours explicitement configuré et autorisé peut être essayé.
`onboarding@resend.dev` n'est jamais utilisé pour les familles. Sans expéditeur de
production accepté, l'e-mail échoue et reste visible dans le journal.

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
- Le contenu des e-mails ordinaires est conservé au plus **30 jours**; pendant ce délai,
  un message en échec peut être relancé (`POST /api/platform/emails/:id/retry`) ou en lot
  (`…/emails/retry-failed`). Après expiration, le corps est purgé et il faut recréer le
  message depuis l'action d'origine.
- Les liens de connexion, codes et autres contenus sensibles ne sont pas conservés dans
  la file et ne peuvent pas être relancés tels quels : régénérez un nouveau lien ou accès.
  Les compteurs et le motif d'échec restent visibles dans l'administration.
- Les SMS peuvent être relancés depuis l'administration (`POST /api/platform/sms/:id/retry`
  ou `…/sms/retry-failed`) selon leur statut et leurs règles de conservation.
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

1. Note saisie → famille notifiée; le compte étudiant universitaire reçoit aussi son e-mail et sa notification in-app
2. Absence → famille et compte étudiant universitaire notifiés, SMS journalisé
3. Annonce publiée → audience choisie notifiée (élèves compris, avec adresse réelle pour l’e-mail)
4. Nouvel enseignant → e-mail + SMS de bienvenue
5. Cours publié → enseignant notifié
6. Admission acceptée → e-mail et SMS au tuteur

Les contrôles ciblés sont `npm run check:notifications` (politique d'expéditeur Resend,
annonces, notes et destinataires étudiant/famille) et `node scripts/check-dunning.mjs`
(relances manuelles/automatiques). Ils utilisent des réponses et relais locaux simulés;
aucun message n'est envoyé à une famille réelle.

Contrôle manuel : `/plateforme` → *Intégrations* affiche le fournisseur e-mail, son
état, les compteurs (envoyés / en file / échecs) et le bouton **Tester l'envoi**.

## 5. Bonnes pratiques

- Pour Resend, vérifiez le domaine dans le compte (`resend.com/domains`) et publiez
  les enregistrements DKIM/SPF requis. L'adresse de test `onboarding@resend.dev` ne
  peut servir qu'à la boîte propriétaire de la clé; l'application ne l'utilise jamais
  pour les destinataires. Sans domaine vérifié ou expéditeur de secours autorisé, les
  messages échouent et le motif s'affiche dans la console.
- Si l'hébergement bloque SMTP, choisissez un relais HTTPS (par exemple le relais
  Apps Script) ou Brevo. Les quotas gratuits varient selon le fournisseur; Brevo exige
  une adresse d'expédition confirmée. Le secours Brevo du relais Google ne s'active
  automatiquement que sur l'erreur exacte de quota Apps Script et doit être configuré.
- Le bouton **Vérifier la connexion** (`POST /api/platform/integration/mail/verify`)
  contrôle la clé et le domaine sans envoyer de message. **Envoyer un test** déclenche,
  lui, un véritable e-mail vers l'adresse saisie : choisissez une boîte que vous
  contrôlez. L'acceptation du fournisseur ne garantit pas l'arrivée; vérifiez la boîte,
  les indésirables et les rejets éventuels. Les codes SMTP sont traduits en conseils
  (`535` → mot de passe d'application, `ETIMEDOUT` → port/réseau, etc.).
- Sans expéditeur exploitable, `/auth/forgot` ne reste pas muet : la demande est
  enregistrée dans `access_requests` et traitée depuis `/plateforme`
  (lien 24 h ou mot de passe temporaire).
- Les SMS sont facturés par le fournisseur : privilégier absence, paiement et
  admission, déjà ciblés par conception.
- Chaque notification part vers **une seule école** : le cloisonnement est
  appliqué à la source (`school_id` / `tenant_id`).

## 6. Journal des envois à la famille

La fiche élève de l'espace école contient un onglet **« Famille »** :
destinataires connus, e-mails réellement transmis (statut, horodatage, erreur
éventuelle) et notifications reçues dans l'espace parent.
API : `GET /api/students/:id/family-notifications`.
