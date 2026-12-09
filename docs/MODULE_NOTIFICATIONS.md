# Notifications automatiques

> Module livré le 2026-12-09 · `server/notify.js` · canaux : in-app, e-mail (Resend/SMTP), SMS

Principe : **chaque action importante prévient les bonnes personnes**, sans jamais
bloquer l'action métier (paiement, note, inscription…). Si un fournisseur est
indisponible, l'opération réussit quand même ; le message reste en file et peut
être relancé.

## 1. Qui est notifié, par quoi

| Action | Parents / tuteurs | Enseignants | Direction |
| --- | --- | --- | --- |
| Élève inscrit / modifié | in-app + e-mail + SMS | — | in-app |
| Paiement, reçu, facture, relance | in-app + e-mail + SMS | — | in-app |
| Note saisie ou modifiée | in-app + e-mail | — | — |
| Absence / retard pointé | in-app + e-mail + SMS | — | — |
| Annonce publiée | in-app (+ e-mail si audience parents) | in-app + e-mail | in-app + e-mail |
| Dossier d'admission reçu | e-mail + SMS de confirmation | — | in-app + e-mail |
| Admission acceptée / refusée / inscrite | e-mail + SMS | — | — |
| Fiche enseignant créée | — | e-mail + SMS (matricule) | — |
| Statut enseignant modifié (congé, départ, retour) | — | e-mail + SMS | — |
| Cours en ligne publié | — | in-app + e-mail + SMS | in-app |

Deux règles de sobriété :
- **Pas de SMS sur les notes** (non urgent, coût) : in-app + e-mail suffisent.
- Un statut de présence **déjà enregistré** ne génère pas de seconde notification.

## 2. Canaux

| Canal | Configuration | Sans configuration |
| --- | --- | --- |
| **In-app** | toujours actif (table `notifications`) | — |
| **E-mail** | `RESEND_API_KEY` (+ `MAIL_FROM`) ou SMTP, ou l'écran `/plateforme` → Intégrations | messages mis en file `en_attente`, visibles dans la console |
| **SMS** | `SMS_API_URL` + `SMS_API_KEY` (+ `SMS_SENDER`) | journalisés `simule` dans `sms_outbox` |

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
- Les SMS sont facturés par le fournisseur : privilégier absence, paiement et
  admission, déjà ciblés par conception.
- Chaque notification part vers **une seule école** : le cloisonnement est
  appliqué à la source (`school_id` / `tenant_id`).
