# Paiement en ligne des frais scolaires — Monerails

Monerails (monerails.com) regroupe **MTN MoMo, Orange Money, Airtel Money, Wave,
M-Pesa…** dans 22 pays africains, plus le paiement par carte, derrière **une seule
API**. C'est l'unique prestataire utilisé pour les paiements en ligne ; les
paiements manuels de l'école (espèces, Mobile Money déclaré, banque, chèque) restent
indépendants. L'école n'a aucun contrat à signer avec chaque opérateur.

## Ce que voit la famille

```
Facture impayée (1 200 000 FCFA)
      │  « Envoyer une demande Mobile Money » → Monerails
      ▼
Page de paiement hébergée  (testmode.monerails.com/c/… ou monerails.com/c/…)
      │  la famille choisit MTN / Orange / Airtel / carte
      │  elle valide sur son téléphone (code reçu par SMS)
      ▼
Webhook signé  →  facture soldée + reçu + e-mail et SMS aux parents
```

Aucune application à installer : la page Monerails fonctionne dans n'importe quel
navigateur de téléphone, en français.

## Mise en route (15 minutes)

1. Créer un compte sur **monerails.com** et terminer la vérification d'entreprise
   (obligatoire pour les clés `mr_live_`).
2. **Developers → API keys** : copier la clé (`mr_test_…` pour tester, `mr_live_…`
   pour encaisser réellement).
3. **Developers → Webhooks → Create endpoint**
   - URL : `https://www.schoolnetacademy.com/api/webhooks/monerails`
   - Événements : **Payments** (`checkout.session.*`)
   - Copier le **secret** affiché (`whsec_…`) : il n'est montré qu'une fois.
4. Dans l'application : **Console → Intégrations → Paiements en ligne (Monerails)**
   - coller la **clé API** et le **secret du webhook** ;
   - **Enregistrer les clés**, puis **Vérifier la connexion** (lecture du solde :
     aucun paiement n'est créé).

C'est tout : dans **Espace école → Finances → Factures**, toute nouvelle
session de paiement en ligne passe par Monerails et ouvre sa page sécurisée.
Aucun adaptateur direct MTN/Airtel/Orange ni prestataire de secours n'est proposé.

## Comment la facture se solde

L'application ne croit jamais un navigateur. Elle attend le **webhook** :

| Contrôle | Détail |
| --- | --- |
| Signature | `Monerail-Signature: t=…,v1=…`, HMAC-SHA256 de `<t>.<corps brut>` avec le secret `whsec_…`, tolérance 5 minutes |
| Référence | `client_reference` relu en base (`payment_intents`), donc rattaché à une école |
| Fournisseur | l'intention doit être de type `monerails` (sinon `409`) |
| Montant | un montant différent de celui attendu est refusé (`409`) et journalisé |

### Champs Checkout effectivement rapprochés

À la création de session, la réponse peut être nue, sous `data` ou enveloppée
sous `data.object`. L'application exige l'identifiant (`id` ou `session_id`),
`status = open`, le montant entier, la devise, `client_reference` identique à la
référence locale et une URL HTTPS Monerails (`url`, `checkout_url` ou
`checkoutUrl`). Une réponse incomplète n'ouvre jamais le lien.

Pour le webhook signé, l'événement utilise `type` et `data.object`. La référence
est lue dans `client_reference` ou `metadata.reference` / `metadata.client_reference`;
la session est comparée à l'identifiant enregistré (`id`, `session_id` ou
`checkout_session_id`). Le montant et la devise sont vérifiés au niveau de
l'objet ou de son sous-objet `payment`. Un événement marqué payé ne peut activer
l'abonnement que si ces données correspondent à l'intention. Les tests locaux
couvrent les réponses enveloppées, le format événement `data.object`, les
références en métadonnées, les montants/devise imbriqués et les rejouements.

Ensuite : reçu généré, facture passée à « payée », encaissement inscrit en caisse,
e-mail **et** SMS envoyés aux parents.

Si le webhook tarde, la page de retour famille interroge Monerails côté serveur
(`GET /v1/checkout/sessions/:id`). Le parent peut aussi toucher **Vérifier** dans
l'historique des paiements. Le serveur ne crédite la facture qu'après réponse
Monerails confirmant l'état payé et, quand ces champs sont fournis, le montant et
la devise. Si Monerails est injoignable ou si la session reste ouverte, l'intention
reste « en attente » : ne payez pas une seconde fois.

## Parcours du minerval depuis l'espace parent

Pour qu'un parent puisse payer, les quatre conditions sont nécessaires :

1. l'école a créé une **facture** pour l'élève et le compte parent est rattaché à cet élève ;
2. l'école a activé **Finances → Paramètres → Encaissement en ligne** ;
3. la plateforme a ouvert le pays de l'école et configuré **la clé API et le secret du webhook signé** Monerails ;
4. le parent ouvre **Paiements → Payer les frais en ligne**, choisit l'enfant puis la facture, vérifie le montant et continue sur la page hébergée Monerails.

Après confirmation, la facture, le reçu et l'historique famille sont mis à jour.

## Frais réseau et solde du portefeuille

Pour les paiements familiaux Mobile Money dont le pays, la devise et l'opérateur
ont un barème connu, l'interface affiche le **principal**, la **majoration de
réseau** et le total avant la redirection. `familyPaymentQuote()` utilise le
barème public versionné dans `server/monerailsFees.js` pour estimer les frais de
collecte et réserver aussi le frais de payout ultérieur; le Checkout est créé
avec le total calculé et l'opérateur sélectionné. Les combinaisons sans tarif
vérifié restent bloquées. La majoration n'est pas un champ `fee_payer` Monerails :
elle est incluse dans le montant demandé au Checkout et doit être annoncée avant
le paiement.

Le barème est une estimation publique, pas une garantie du tarif contractuel.
À la confirmation, l'application enregistre le `fee` et le `net` réellement
retournés par Monerails lorsqu'ils sont disponibles. Le solde retirable est
calculé à partir du net confirmé, des réserves de payout en cours et du barème
de payout sélectionné. Une collecte sans frais/net confirmé est signalée comme
non rapprochée et ne finance pas un retrait. Si le net reçu ne couvre pas le
principal et la réserve de payout attendue, l'écart reste visible et le montant
retirable est limité au solde prestataire effectivement couvert.

Pour modifier ou valider le barème, comparer les valeurs codées et leurs sources
par pays/opérateur avec le contrat Monerails du compte. Une modification de tarif
peut changer le total présenté à la famille; elle doit être vérifiée avant une
mise en production.

## Retraits Mobile Money via l'API Payouts

Le parcours école appelle maintenant `POST /v1/payouts` pour soumettre un retrait
Mobile Money. Il exige une clé API, un secret de webhook, un opérateur couvert par
un barème local et un solde suffisant pour le montant demandé **plus** le frais
estimé. Le minimum de retrait est configurable par la plateforme; le pourcentage
vient du barème public versionné, pas de ce réglage minimum.

La demande réserve immédiatement les fonds et utilise sa référence comme clé
d'idempotence. Le serveur rapproche la réponse, le webhook signé ou une
vérification API à la demande par référence ou identifiant; il compare le montant
et la devise lorsqu'ils sont renvoyés et enregistre le frais réel communiqué.
Tout écart est signalé. En cas de réponse réseau incertaine, l'interface conserve la demande
et propose de vérifier son statut : ne pas créer une seconde demande. Les statuts
finaux proviennent de Monerails; une incohérence ou un écart de frais est
journalisé et signalé. Le payout automatique actuel est Mobile Money seulement;
les demandes bancaires et les anciennes demandes manuelles restent des cas
séparés.

Au Congo-Brazzaville, le zéro initial appartient au numéro mobile national :
conserver ce zéro après `+242` (par exemple `+242 06…`). L'application valide
les longueurs/plages mobiles CG et transmet à Monerails le MSISDN en chiffres,
avec ce zéro (`24206…`). Le numéro tronqué `+242 6…` est refusé avant l'appel
fournisseur. Après un refus définitif, corrigez le bénéficiaire puis créez une
nouvelle demande; ne réutilisez pas une demande dont le statut est encore en cours.

## Tester sans facture : le lien de paiement de 100 FCFA

Console → Intégrations → Paiements en ligne → **Tester un paiement (100 FCFA)** :

1. un vrai lien de paiement Monerails est créé (référence `SELFTEST-…`) et ouvert
   dans un nouvel onglet ;
2. payez sur la page (en mode test, aucun argent ne circule) ;
3. revenez dans la console : **« Webhook reçu — checkout.session.completed (payé) »**
   s'affiche sous le bouton.

Si le webhook n'arrive pas : l'URL déclarée dans Monerails (*Developers →
Webhooks*) n'est pas `https://www.schoolnetacademy.com/api/webhooks/monerails`, ou le
secret du webhook n'a pas été enregistré. C'est le contrôle le plus rapide avant
de faire payer une vraie famille.

## Mode test

Avec une clé `mr_test_…`, la page de paiement est une page de test : les montants
ne sont pas réels, mais tout le parcours (session, code, webhook, reçu, e-mails)
est identique à la production. C'est le bon moyen de former l'équipe avant
d'encaisser le premier franc.

## Repères techniques

| Élément | Valeur |
| --- | --- |
| Base API | `https://api.monerails.com/v1` |
| Session de paiement | `POST /v1/checkout/sessions` (`Idempotency-Key` = référence de l'intention) |
| Webhook | `POST /api/webhooks/monerails` |
| Vérification | `GET /v1/balance` (bouton « Vérifier la connexion ») |
| Montants | entiers, en unités mineures (XAF : le franc, sans décimale) |
| Devises | XAF, XOF, GNF, CDF, KES, GHS, UGX, TZS, RWF |

Pour les abonnements, les tarifs du catalogue et l'historique local sont en
unités majeures (par exemple 72 000 CDF). Le champ Checkout envoyé à Monerails
est converti en unité mineure : facteur 100 pour CDF, KES et GHS; facteur 1
pour XAF, XOF, GNF, UGX, TZS et RWF. CDF fait exception à la convention locale
de l'application, qui l'affiche et le conserve en unités entières.

Les offres Essentiel et Pro sont les seules proposées au paiement public en
ligne. L'offre Université reste annuelle, mais son tarif interne n'est pas publié
dans le catalogue public et tout Checkout direct est refusé côté serveur.
L'établissement contacte le service ; l'équipe enregistre ensuite le règlement
convenu et active l'abonnement via l'activation manuelle. Cette activation
conserve le terme annuel de 12 mois et utilise le prix courant du CMS.

Les montants Essentiel et Pro viennent aussi du CMS : le catalogue public, la
facturation et le calcul du Checkout utilisent la même valeur enregistrée. Pour
les offres mensuelles, `months` multiplie à la fois le montant et la période
activée; le prix annuel Université n'est jamais remultiplié par 12.

Variables d'environnement équivalentes : `MONERAILS_API_KEY`,
`MONERAILS_WEBHOOK_SECRET`, `MONERAILS_BASE_URL`.

## Paiements manuels et historique

Les méthodes manuelles enregistrées par l'école restent inchangées (espèces,
Mobile Money déclaré, virement, chèque, carte encaissée sur place, etc.). La
suppression des adaptateurs SasPay, MTN/Airtel/Orange directs, Stripe et PayPal
ne supprime aucune facture, intention, transaction, écriture comptable ou reçu
historique. Les intentions MTN/Airtel/Orange directes restent consultables ;
leurs anciens webhooks sont désactivés et ces intentions ne peuvent plus être
confirmées par la simulation Monerails. Tout règlement ancien à rapprocher se
traite manuellement dans les paiements de l'école.

## Parcours d'abonnement public (client → paiement → activation)

1. Sur le site public, le client choisit son offre (`/inscription?plan=pro&pay=1`
   depuis la grille tarifaire) puis « Payer et activer mon espace ».
2. L'API `POST /api/platform/signup` crée l'espace (essai) puis ouvre une session
   Monerails (`startSubscriptionCheckout`, `server/subscriptions.js`) **sans
   restriction de pays** : la page affiche Mobile Money (tous opérateurs du pays)
   et carte bancaire. La référence `ABO-…` est stockée dans `payment_intents`
   sans facture d'élève (`invoice_id NULL`) et porte `metadata.kind = subscription`.
3. Le client règle ; Monerails appelle le webhook signé. La branche « intention
   sans facture » active l'abonnement (`activateFromIntent` → `activateSubscription`) :
   `status = actif`, période ajoutée à `paid_until` si elle est encore valide,
   sinon à partir d'aujourd'hui (1 mois pour Essentiel/Pro, 12 mois pour
   Université), ligne `subscriptions` créée, e-mail + SMS + notification à la direction, audit
   `abonnement.paiement_en_ligne`. La prolongation part de `paid_until` existant :
   aucun jour payé n'est perdu.
4. La page `/paiement/succes?ref=…` interroge `GET /api/public/subscription/:reference`
   (polling 5 s) et confirme l'activation ; `/paiement/annule` invite à réessayer.

Depuis l'espace connecté, la page **Abonnement** utilise
`POST /api/platform/billing/checkout` (même parcours, redirection
`window.location.assign`).

### Échéance = fermeture immédiate

`accessState()` compare `paid_until` à l'heure courante **à chaque requête** :
pas de tâche de nuit, pas de cache. Dès l'échéance dépassée, l'API répond
`402 ABONNEMENT_REQUIS` sur tout le périmètre de l'établissement, sauf
`/platform/billing*`, `/auth/*` et le site public. Le message distingue essai
terminé, abonnement expiré et compte suspendu.

### Activation manuelle (règlement hors ligne)

- Le client déclare un virement ou un règlement au guichet :
  `POST /api/platform/billing/pay` renvoie **202** avec un ticket
  (`TCK-…`, catégorie `facturation`) et prévient l'équipe. **Aucune activation
  n'a lieu** : un client ne s'ouvre jamais l'accès tout seul.
- L'équipe plateforme vérifie l'encaissement puis active :
  Établissements → **Activer un abonnement** (`POST /api/platform/tenants/:id/subscribe`),
  ou `POST /api/platform/tenants/:id/activate-manual` pour prolonger l'essai.

### Pourquoi un paiement est refusé (« Paiement refusé par l'opérateur »)

Ce message est affiché par la page Monerails : **c'est l'opérateur Mobile Money
qui refuse**, pas le site. Causes courantes, dans l'ordre :

- solde Mobile Money insuffisant (45 000 FCFA + frais opérateur) ;
- compte Mobile Money non activé pour les paiements en ligne, ou non enregistré ;
- numéro appartenant à un autre opérateur que celui sélectionné (Congo : MTN 06…,
  Airtel 04/05…) ;
- demande d'approbation non validée sur le téléphone (code USSD / PIN), délai
  dépassé ;
- plafond journalier de l'opérateur atteint, compte bloqué, ou nom du titulaire
  différent de celui saisi.

Le motif exact est désormais conservé (`failure_code`, `failure_message`) dans
`payment_intents.payload.failure`, journalisé (`abonnement.paiement_echec`) et
affiché sur `/paiement/annule` — il n'apparaît que si le webhook est accepté,
d'où l'importance du secret (§ suivant). Sans motif remonté, aucun montant n'est
activé : l'école reste en essai.

### Filet de sécurité : confirmation serveur à serveur

Même si le webhook est refusé ou retardé, l'abonnement s'active :

- la page de retour appelle `POST /api/public/subscription/:reference/confirm`
  (30 vérifications / 15 min / adresse) ;
- l'équipe dispose de **« Rattraper les paiements en attente »**
  (`POST /api/platform/integration/payments/reconcile`, rôles owner/manager) qui
  repasse sur les intentions des 7 derniers jours.

Dans les deux cas, c'est `GET /v1/checkout/sessions/:id` **avec la clé du serveur**
qui fait foi : le navigateur ne peut jamais déclencher une activation, et une
réponse inconnue ou une panne réseau ne modifie rien (« indéterminé »).

### Dépannage « signature invalide »

Le secret est **propre à chaque endpoint** : celui affiché pour un autre webhook
(ou un ancien endpoint supprimé) ne vérifiera jamais les signatures. L'écran
Intégrations → Paiements affiche l'empreinte du secret enregistré (longueur,
début, fin) : elle doit correspondre à celle de l'endpoint qui pointe vers
`https://www.schoolnetacademy.com/api/webhooks/monerails`.

### Prérequis pour un paiement réel

`MONERAILS_API_KEY` (`mr_test_…` ou `mr_live_…`) et `MONERAILS_WEBHOOK_SECRET`
(`whsec_…`, préfixe compris) doivent être enregistrés dans
**Plateforme → Intégrations → Paiements**, avec l'URL
`https://www.schoolnetacademy.com/api/webhooks/monerails`. En mode test, seuls les numéros de
test sont acceptés (Congo `24200000001` succès, `…002` en attente, `…003` échec).
