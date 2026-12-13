# Messagerie école ↔ familles et publication des résultats

Deux canaux complémentaires : **la conversation** (une famille pose une question,
l'école répond) et **la publication** (l'école diffuse les résultats, chaque
famille est prévenue individuellement).

## 1. Messagerie — `/app/messages` (admin, enseignant, personnel, parent)

### Côté famille

Le parent ouvre une conversation en choisissant un **sujet** :

| Sujet | Usage |
| --- | --- |
| Support de l’école | Problème d’accès, de compte, de plateforme |
| Scolarité | Notes, absences, classe, devoirs |
| **Sécurité** | Portail, incidents, transport, surveillance |
| Santé | Infirmerie, traitement, allergie |
| Paiement | Frais, reçus, échéances |
| Autre demande | Tout le reste |

Il peut rattacher la conversation à **un enfant** (ou « toute la famille ») et
reçoit la réponse **par e-mail et par SMS**, en plus de la notification dans
l'espace. Le parent ne peut pas clôturer un fil (c'est l'école qui décide).

### Côté école

La direction, les enseignants et le personnel voient les demandes de leur
établissement, avec un compteur de non-lus, un filtre *En cours / Clôturées* et
le sujet. Ils répondent ; la famille est prévenue automatiquement. Ils clôturent
la conversation une fois réglée (une réponse sur un fil clos est refusée : « Cette
conversation est close »).

### Cloisonnement

- Une famille ne lit **que** ses propres fils : le fil d'une autre famille renvoie
  `404` (et non `403`, pour ne rien révéler).
- L'école ne voit que les fils de `son` établissement.
- Chaque ouverture et chaque clôture sont journalisées
  (`message.ouverture`, `message.cloture`).

## 2. Publication des résultats — `/app/resultats`

La direction (ou l'administration) clique **« Publier aux familles »** :

1. les moyennes et rangs sont calculés par le moteur de notation existant
   (moyennes pondérées, rang de classe) ;
2. une ligne `result_publications` est créée (trimestre, classe, auteur, date) ;
3. **chaque famille reçoit** : notification dans l'espace, e-mail et SMS
   personnalisés — « Résultats Trimestre 1 de Ida : 11,72/20 (rang 7/20) » ;
4. le parent retrouve la publication dans *Résultats* (bandeau « Résultats
   publiés le … ») et sur son tableau de bord (moyenne + rang de chaque enfant).

Règles :

- Les élèves **sans note** ne sont pas annoncés (compteur « sans note »).
- Si l'option « bloquer les bulletins pour impayé » est active, les familles
  concernées ne reçoivent rien tant que la dette dépasse le seuil : le secrétariat
  les invite à régulariser.
- Seule la direction publie : un parent reçoit `403`.
- L'envoi se fait par paquets de 6 familles pour rester dans le temps de réponse
  et ne pas saturer le fournisseur d'e-mail.

## 3. « Tout ce que fait l’école, la famille le reçoit »

Chaque événement est notifié, et l'école peut couper un canal par événement dans
*Paramètres → Notifications* :

| Événement | E-mail | SMS |
| --- | --- | --- |
| Inscription / fiche élève | oui | oui |
| Paiement enregistré | oui | oui |
| Note saisie ou modifiée | oui | — |
| Absence / retard | oui | oui |
| Candidature et décision | oui | oui |
| Annonce de l’établissement | oui | — |
| Prêt de bibliothèque | oui | oui |
| Carte scolaire | oui | oui |
| Document et bulletin | oui | oui |
| **Résultats publiés** | oui | oui |
| **Message de l’école** | oui | oui |

Les envois sont « best-effort » : une panne d'e-mail ou de SMS n'empêche jamais
la famille d'écrire, ni l'école de répondre ou de publier. Le journal
(`/api/notifications`, `email_outbox`, `sms_outbox`) conserve la trace.

## 4. Tableaux de bord par rôle

| Rôle | Ajouts |
| --- | --- |
| Parent | Carte **Messagerie** (non lus, accès direct), carte **Résultats publiés** (moyenne + rang de chaque enfant), raccourci « Écrire à l’école » |
| Enseignant | Carte **Messagerie** (demandes des familles à traiter) |
| Personnel | Carte **Messagerie** avec les sujets de son établissement |
| Direction | Cartes **Messagerie** et **Publication des résultats**, accès à la publication depuis *Résultats* |

## 5. API

| Méthode | Route | Rôle |
| --- | --- | --- |
| GET | `/api/messages?status=ouvert&category=securite` | tous |
| POST | `/api/messages` `{subject, category, body, studentId?}` | tous |
| GET | `/api/messages/:id` | auteur / école |
| POST | `/api/messages/:id/messages` `{body}` | auteur / école |
| POST | `/api/messages/:id/close` | école |
| POST | `/api/grades/publish` `{term, classId?, title?, body?}` | direction |
| GET | `/api/grades/publications` | tous (filtré par classe pour les familles) |

## 6. Vérifié par l’audit

`npm run check` (296 contrôles) couvre : ouverture d'un fil « sécurité » par un
parent, visibilité et réponse de l'école, compteurs de non-lus, cloisonnement
entre familles (404), clôture réservée à l'école, refus de réponse sur un fil clos,
publication des résultats avec notification reçue côté famille et refus de
publication pour un parent.
