# Paiement en ligne des frais scolaires — Monerails

Monerails (monerails.com) regroupe **MTN MoMo, Orange Money, Airtel Money, Wave,
M-Pesa…** dans 22 pays africains, plus le paiement par carte, derrière **une seule
API**. L'école n'a aucun contrat à signer avec chaque opérateur.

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

C'est tout : dans **Espace école → Finances → Factures**, le bouton
« Envoyer une demande Mobile Money » propose désormais **Monerails** en premier,
et ouvre la page de paiement dans un nouvel onglet.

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

Si le webhook n'arrive pas (réseau coupé côté opérateur), l'intention reste
« en attente » : elle apparaît dans **Finances → Relances & Mobile Money** et peut
être rapprochée à la main.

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

## Alternative sans prestataire

Le module garde les connecteurs directs MTN / Airtel / Orange (variables
`MOMO_*`) : utiles si une école obtient un accès opérateur direct. Les deux voies
cohabitent ; Monerails est simplement plus rapide à mettre en place et couvre
plus de pays.
