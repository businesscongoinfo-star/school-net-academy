# Paiements par pays, encaissement des écoles et retraits

Trois niveaux, trois responsabilités distinctes.

## 1. Plateforme — quels pays peuvent payer en ligne

Console : **Plateforme → Paiements & pays** (rôles `owner`, `manager`, `finance`).

### Pays

Chaque pays d'encaissement Mobile Money (25 pays : XAF, XOF, GNF, CDF, GMD, UGX,
TZS, RWF, KES, GHS, NGN…) apparaît avec sa devise, ses opérateurs et l'état de
Monerails. Un bouton l'**ouvre** ou le **ferme**.

Pays fermé ⇒ aucune nouvelle session de paiement n'est créée pour les
établissements de ce pays (abonnement plateforme **et** frais d'inscription), avec
un message explicite. Les encaissements déjà reçus restent retirables.

Les pays hors liste (Europe, Amérique…) ne sont pas bloqués : ils n'ont pas
d'opérateur Mobile Money, le paiement se fait par carte.

### Prestataire de paiement en ligne

Monerails est l'unique prestataire en ligne pour les inscriptions, factures et
abonnements. La clé API et le secret du webhook se gèrent dans *Plateforme →
Intégrations → Paiements*. Il n'existe plus de prestataire de secours ni de
configuration d'adaptateur MTN/Airtel/Orange direct, SasPay, Stripe ou PayPal.

Les anciennes configurations de secours sont supprimées lors de la première
lecture du réseau ; les pays ouverts et la politique de retrait sont conservés.
Cette opération ne touche pas aux paiements ou reçus déjà enregistrés.

### Frais et demandes de retrait

La plateforme fixe les **frais de transfert** (% du retrait) et le **retrait
minimum**. Elle valide ensuite les demandes : *Valider* → *Marquer payé* (ou
*Refuser*, ce qui libère le montant).

## 2. École — encaisser en ligne et retirer

### Activer l'encaissement

*Paiements avancés → Réglages financiers* : case **« Encaisser les paiements en
ligne »**. Tant qu'elle est décochée, les familles voient « sur place » ou
« Mobile Money » (déclaration), jamais la page de paiement. Cela ne désactive pas les
encaissements manuels saisis par l'école (espèces, virement, chèque, Mobile Money
déclaré ou autre moyen enregistré).

### Fixer les frais d'inscription

Même écran, carte **« Frais d'inscription en ligne »** : montant, libellé
(« Frais de dossier non remboursables »), caractère obligatoire. Ce montant est
celui que la famille règle sur son dossier.

### Suivre et retirer

*Paiements avancés → Encaissements & retraits*, et carte **« Encaissements en
ligne »** sur le tableau de bord de la direction :

- **encaissé en ligne** (frais d'inscription, factures réglées en ligne) ;
- **retraits engagés** ; **solde disponible** = encaissé − retraits non refusés ;
- demande de retrait (Mobile Money ou banque), frais affichés avant validation :
  net = montant − frais ; le montant est **réservé immédiatement** pour qu'un même
  encaissement ne soit jamais retiré deux fois ;
- historique des mouvements et statut de chaque retrait (demandé, validé, payé,
  refusé).

Les demandes de retrait sont réservées à la **direction** (`admin`) : un
enseignant ou un parent reçoit `403`.

## 3. Familles — payer l'inscription en ligne

Sur `/dossier/<token>`, le bloc « frais » propose **« Payer en ligne »** dès que
l'école a activé l'encaissement et que le pays est ouvert : la page Monerails
prend le relais (Mobile Money du pays ou carte).

Confirmation, dans cet ordre de robustesse :

1. **webhook signé** `checkout.session.completed` → dossier `paye`, ligne
   `admission_payments` confirmée, école créditée, e-mail + SMS à la famille ;
2. **vérification serveur à serveur** (`POST /api/public/admissions/:token/confirm`,
   `GET /v1/checkout/sessions/:id` avec la clé du serveur) si le webhook n'arrive
   pas ;
3. sinon le dossier reste **à payer** : aucune activation sur déclaration, aucune
   écriture comptable.

## Invariants et sécurité

- Un pays fermé refuse l'encaissement, même avec des clés valides.
- Aucun solde n'est stocké : il est recalculé depuis les intentions payées et les
  retraits, donc il ne peut pas dériver.
- Chaque action sensible est journalisée : `plateforme.pays_paiement`,
  `plateforme.agregateur_paiement`, `plateforme.frais_retrait`,
  `plateforme.retrait_valider|payer|refuser`, `finance.frais_inscription`,
  `finance.demande_retrait`, `admission.paiement_en_ligne`.
- Les montants restent en entiers (plus petite unité de la devise).

## Vérifié par l'audit

`npm run check` couvre : pays fermé/rouvert, Monerails seul dans le catalogue,
refus des anciens adaptateurs, conservation de l'API d'historique, frais
d'inscription enregistrés par l'école, retrait refusé aux enseignants et parents,
minimum de retrait appliqué.
