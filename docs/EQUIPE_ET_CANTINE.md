# Équipe, rôles et cantine

## 1. Chaque membre du personnel a son propre accès

La direction crée les comptes depuis **Paramètres → Équipe & accès** (`/app/equipe`).

| Point | Comportement |
| --- | --- |
| Création | La direction saisit le nom, l'adresse (identifiant de connexion) et le rôle. Un mot de passe provisoire est généré et affiché **une seule fois**, avec un bouton de copie. |
| Connexion | Chaque membre se connecte sur la page de connexion avec **sa** adresse et **son** mot de passe ; il arrive directement dans son espace métier (cantine, caisse, bibliothèque…). |
| Données | Tout reste cloisonné par établissement : un membre ne voit que les données de son école et, à l'intérieur, que son domaine. |
| Contrôle | La direction peut changer le rôle, suspendre un accès, réactiver et régénérer un mot de passe à tout moment. |
| Départ | Le compte est **suspendu**, jamais supprimé : notes, présences et encaissements restent attachés à l'école. La suspension coupe immédiatement les sessions ouvertes. |
| Propriétaire | Le propriétaire de l'établissement ne peut pas être suspendu ni retiré de la direction. |

### Rôles disponibles (`server/roles.js`)

| Rôle | Domaines ouverts |
| --- | --- |
| Directeur / Directrice | Tous (création d'équipe comprise) |
| Censeur / Préfet des études | Élèves, classes, présences, notes, emploi du temps, cartes, rapports |
| Surveillant général | Élèves, classes, présences, annonces |
| Secrétaire / Scolarité | Élèves, inscriptions, classes, cartes, annonces |
| Comptable | Paiements, finance, élèves, rapports |
| Caissier / Caissière | Paiements, finance, élèves |
| Enseignant | Élèves, classes, présences, notes, cours, emploi du temps, bibliothèque |
| Bibliothécaire | Bibliothèque, élèves |
| Responsable de cantine | Cantine, élèves |
| Infirmier / Infirmière | Élèves, présences |
| Logistique & stocks | Cantine, résidences, élèves |
| Accueil / Sécurité | Présences, cartes |
| Doyen / Chef de département | Université, élèves, notes, cours, emploi du temps |
| Responsable des examens | Notes, élèves, classes, rapports |

### Le contrôle est côté serveur

Le menu masqué ne suffit pas : `requireAuth` vérifie, pour tout compte `staff`, que
le chemin demandé appartient à un domaine autorisé (`moduleForPath` +
`staffCanAccess`). Un comptable qui appelle `/api/grades` reçoit `403 ACCES_MODULE_REFUSE`,
même avec un cookie valide. Le tableau de bord des comptes du personnel renvoie une
vue réduite, sans montants financiers.

## 2. Cantine

Module `cantine`, page `/app/cantine`.

- **Menus** : un menu par jour et par service (petit-déjeuner, déjeuner, goûter, dîner).
  Réenregistrer met à jour le menu existant (aucun doublon).
- **Abonnements** : un seul abonnement actif par élève (formule jour / semaine / mois /
  trimestre, nombre de repas par semaine, montant).
- **Pointage des repas** : `POST /api/canteen/servings` (élève, matricule ou carte).
  Le pointage est **idempotent** : repasser la carte renvoie `alreadyServed: true`
  au lieu de créer un second repas.
- **Recettes** : cumul mensuel calculé sur les repas réellement servis.
- **Aucune suppression** : un abonnement se suspend (`status = 'suspendu'`), un menu
  se corrige ; l'historique reste pour la comptabilité.

Le personnel « cantinier » n'ouvre que ces écrans et la liste des élèves ; les tarifs
et abonnements restent sous le contrôle de la direction.

## 3. Vérifications automatiques

`npm run check` couvre (groupes « Équipe & rôles » et « Cantine ») :

- catalogue des rôles (14 rôles) ;
- création d'un accès comptable par la direction, connexion du membre, domaines transmis ;
- paiements `200` mais notes `403` pour un comptable ; gestion d'équipe refusée ;
- suspension immédiate (session coupée + connexion `403`) puis réactivation ;
- changement de rôle pris en compte sans reconnexion ;
- régénération du mot de passe ;
- menu publié puis mis à jour, abonnement unique, pointage idempotent, recettes ;
- cloisonnement : la cantine d'une école est invisible depuis une autre ;
- un responsable de cantine atteint `/api/canteen` et pas `/api/payments`.

## 4. Transmettre un accès quand l'e-mail ne part pas

Un compte ne dépend jamais d'un e-mail pour être utilisable. Le canal e-mail est
le plus fragile en production (domaine d'expédition non vérifié chez le
fournisseur, quota atteint, adresse d'école inexistante) : l'application le
traite comme un confort, pas comme un prérequis.

- À la création d'un accès (et à chaque régénération de mot de passe), les
  identifiants s'affichent **une seule fois** dans Équipe, avec un message prêt
  à envoyer : bouton **Copier le message** et bouton **WhatsApp** (numéro du
  membre prérempli, indicatif +242 ajouté aux numéros locaux).
- `GET /api/team` renvoie `mail` (`canDeliver`, `advice`, dernier incident) et
  `loginUrl`. Si le canal e-mail est inopérant, un bandeau l'explique et propose
  une remise manuelle du message par copie/WhatsApp. Un statut e-mail accepté ne
  garantit pas que le message soit arrivé en boîte.
- « Mot de passe oublié » n'annonce un envoi que s'il est confirmé ; sinon la
  demande est enregistrée (`access_requests`) et visible dans la console
  d'administration, qui peut rétablir l'accès.
- Côté fournisseur : dès qu'un domaine est **vérifié** dans la console Resend,
  l'envoi peut basculer automatiquement dessus (`resend-verified`), sans redéploiement.
  À défaut, seul un expéditeur de secours explicitement configuré et accepté par Resend
  est tenté; sans expéditeur autorisé, l'envoi échoue. L'adresse de test
  `onboarding@resend.dev` n'est jamais utilisée pour les parents ou les membres de l'équipe.

Vérifications : `GET /api/team` expose le canal, la création renvoie nom + lien
de connexion + mot de passe provisoire, et `/api/auth/forgot` répond de façon
neutre sans révéler l'existence d'un compte.

### Lien d'accès : rien ne se perd

Un mot de passe provisoire affiché une seule fois est une impasse dès que la
fenêtre est fermée. Le lien d'accès supprime le problème :

- `POST /api/team/:id/access-link` → lien personnel `/invitation?token=…`,
  valable **72 h**, **usage unique**, générable autant de fois que nécessaire.
- Le membre ouvre le lien et **choisit lui-même son mot de passe** : aucun
  secret ne circule, rien à retenir pour la direction.
- Transmission en un geste : bouton **Copier le message** et bouton **WhatsApp**
  depuis l'écran Équipe.
- Un compte suspendu ne peut pas recevoir de lien (400) ; l'usage du lien
  referme la demande d'accès éventuelle et journalise l'événement.
- Table `access_links` migrée automatiquement ; aucun ancien lien ne redevient
  valide.

## 5. Prouver que les données réelles sont enregistrées

L'école ne doit pas avoir à croire l'application sur parole.

- `GET /api/export/proof` : compteurs réels de l'établissement (élèves, classes,
  enseignants, comptes, paiements, notes, présences, annonces, cantine), version
  publiée et heure de publication, écritures en attente, dernier incident.
- `POST /api/export/reload-check` : **recharge l'instantané distant** puis
  compare les compteurs avant/après. Réponse `identical: true` = ce qui est
  affiché est exactement ce qui est enregistré sur le serveur.
- Écran **Paramètres → Données & sauvegardes** : bloc « Mes données sont-elles
  vraiment enregistrées ? » avec les deux boutons et le verdict lisible.
- Rappel du garde-fou : une écriture ne répond « enregistré » qu'**après**
  publication de l'instantané ; sinon l'API renvoie `503
  PERSISTANCE_NON_CONFIRMEE` et rien n'est présenté comme sauvegardé.
