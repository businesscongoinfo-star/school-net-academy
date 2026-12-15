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
   - URL : `https://<votre-domaine>/api/webhooks/monerails`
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
Le portefeuille de l'école est un **solde local théorique**, pas une lecture du
solde Monerails : aujourd'hui il additionne le principal des paiements confirmés
et soustrait les retraits enregistrés. Il ne réconcilie pas encore les champs
`fee`/`net` remontés par Monerails. Ne pas promettre qu'un retrait du montant brut
est immédiatement finançable.

## Frais réseau : limite du Checkout hébergé

La documentation Monerails v1 consultée (version publiée le 30 octobre 2026)
confirme que le Checkout hébergé ne propose pas de champ `fee_payer`, surcharge ou
commission à ajouter au payeur. Le guide précise que le client ne paie pas de frais
sur la page et que les frais de collecte habituels sont débités du solde Monerails.
Le résultat de la collecte renvoie ensuite `fee` et `net` (`amount - fee`). Voir
[Checkout](https://docs.monerails.com/guides/checkout/),
[Collections](https://docs.monerails.com/api-reference/collections/) et
[Tarifs](https://monerails.com/pricing).

Monerails indique que ses tarifs peuvent varier selon le pays, l'opérateur et le
volume, et que le contrat fait foi lorsqu'un tarif public n'est pas applicable.
Pour le Congo (`CG`, `XAF`), la couverture officielle répertorie MTN MoMo et
Airtel Money; l'API est ouverte aux paiements et aux retraits Mobile Money, pas
aux virements bancaires. La session hébergée actuelle laisse le parent choisir
l'opérateur après sa création : l'application ne connaît donc pas le tarif exact
à ajouter avant de créer une session.

**Ne pas ajouter une majoration estimée ni réutiliser le taux de retrait configuré
comme s'il s'agissait du tarif Monerails.** Pour faire supporter la collecte au
parent sans montant arbitraire, il faut obtenir le barème applicable à notre
compte pour chaque pays/opérateur et confirmer avec Monerails que l'ajustement du
montant facturé est autorisé. L'interface devra alors annoncer le total et la
majoration avant de rediriger vers le Checkout, et restreindre la session à la
méthode dont le tarif est connu. Tant que cela n'est pas confirmé, le Checkout ne
facture que le montant de la facture et le portefeuille reste affiché comme brut.

## Retraits automatiques : API disponible, intégration à faire

Monerails documente `POST /v1/payouts` pour transférer un montant à un destinataire
Mobile Money ou bancaire; le payout renvoie son propre `fee`, réservé **en plus**
du montant envoyé, et peut rester `processing` jusqu'au webhook
`payout.succeeded` ou `payout.failed`. Au Congo, seul le retrait vers un wallet
Mobile Money est ouvert; un virement bancaire n'est pas pris en charge. Voir
[Couverture](https://docs.monerails.com/coverage/),
[API Payouts](https://docs.monerails.com/api-reference/payouts/) et
[Webhooks](https://docs.monerails.com/webhook-events/).

Le code actuel n'appelle pas cette API : les retraits sont des demandes validées
et marquées payées par la plateforme. Avant d'activer le payout automatique, il
faut enregistrer et valider pour chaque école le nom du bénéficiaire, le numéro et
l'opérateur, gérer les statuts/signatures/idempotence des payouts, et réconcilier
les frais de collecte et de payout avec le solde propre à l'école. Le taux de
retrait existant dans les paramètres plateforme ne remplace pas le `fee` retourné
par Monerails.

## Tester sans facture : le lien de paiement de 100 FCFA

Console → Intégrations → Paiements en ligne → **Tester un paiement (100 FCFA)** :

1. un vrai lien de paiement Monerails est créé (référence `SELFTEST-…`) et ouvert
   dans un nouvel onglet ;
2. payez sur la page (en mode test, aucun argent ne circule) ;
3. revenez dans la console : **« Webhook reçu — checkout.session.completed (payé) »**
   s'affiche sous le bouton.

Si le webhook n'arrive pas : l'URL déclarée dans Monerails (*Developers →
Webhooks*) n'est pas `https://<votre-domaine>/api/webhooks/monerails`, ou le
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
   `status = actif`, `paid_until = +30 j` (365 j pour Université), ligne
   `subscriptions` créée, e-mail + SMS + notification à la direction, audit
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
`https://<domaine>/api/webhooks/monerails`.

### Prérequis pour un paiement réel

`MONERAILS_API_KEY` (`mr_test_…` ou `mr_live_…`) et `MONERAILS_WEBHOOK_SECRET`
(`whsec_…`, préfixe compris) doivent être enregistrés dans
**Plateforme → Intégrations → Paiements**, avec l'URL
`https://<domaine>/api/webhooks/monerails`. En mode test, seuls les numéros de
test sont acceptés (Congo `24200000001` succès, `…002` en attente, `…003` échec).
