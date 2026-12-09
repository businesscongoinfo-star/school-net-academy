# Module 2 — Paiements avancés

> Écran : `/app/paiements-avances` (direction) · API : `/api/finance/*` · Webhooks : `/api/webhooks/momo/:provider`
> Drapeau de module : `paiements` (activable/coupable par école depuis la plateforme).

Ce module transforme le simple enregistrement d'un paiement en une **chaîne financière
complète** : plan de frais → facture et échéancier → encaissement (partiel ou total) →
reçu numéroté → rapprochement → relances → caisse journalière → mobile money.

Aucune fonctionnalité existante n'est supprimée : l'écran « Paiements » et l'API
`/api/payments` continuent de fonctionner comme avant.

---

## 1. Règle monétaire

Tous les nouveaux montants sont stockés en **entiers, dans la plus petite unité** de la devise
(`*_minor`). Le franc CFA n'a pas de sous-unité (1 FCFA = 1) ; l'euro et le dollar en ont deux
(1 EUR = 100). On élimine ainsi les erreurs d'arrondi des flottants.

Les colonnes historiques `payments.amount` restent alimentées (devise majeure), et une
**migration douce** renseigne `payments.amount_minor = amount` pour les paiements existants.

| Fichier | Rôle |
| --- | --- |
| `server/money.js` | `toMinor`, `fromMinor`, `formatMinor`, `applyDiscount`, `splitEvenly`, `decimalsOf` |
| `server/finance.js` | moteur : plans, factures, encaissements, reçus, relances, caisse, dette élève |
| `server/momo.js` | connecteurs Mobile Money (MTN / Airtel / Orange) + signature des webhooks |
| `server/routes/finance.js` | API `/api/finance/*` |
| `server/routes/webhooks.js` | route publique `/api/webhooks/momo/:provider` |

## 2. Tables ajoutées (toutes `IF NOT EXISTS`, cloisonnées par `school_id`)

`fee_plans`, `fee_plan_items`, `discounts`, `invoices`, `invoice_items`,
`payment_allocations`, `receipts`, `payment_intents`, `dunning_messages`,
`cash_sessions`, `finance_settings`.

Colonnes ajoutées à `payments` : `invoice_id`, `amount_minor`, `receipt_number`, `provider_ref`.

## 3. Numérotation des reçus

Les reçus reçoivent un numéro **séquentiel sans trou** par école et par année :
`REC-2026-000001`, `REC-2026-000002`… La séquence est `MAX(seq) + 1` dans la table
`receipts` (index unique `(school_id, year, seq)`), jamais un `COUNT(*)` : supprimer un
paiement ne crée donc pas de doublon.

Les factures suivent le format `FAC-2026-0001`, unique par école.

## 4. Parcours fonctionnel

1. **Plan de frais** — lignes libellées (inscription, tranches, cantine, transport…) avec
   montant et décalage en jours. Le total est la somme des lignes.
2. **Remise / bourse** — pourcentage (stocké en points de base : 12,5 % → 1250) ou montant
   fixe. La remise est répartie **au prorata** sur les échéances, la somme des échéances
   restant égale au net.
3. **Facture** — générée pour un élève ; état `emise`, `partielle`, `payee`, `annulee`.
   L'échéance de la facture est celle de sa dernière ligne.
4. **Encaissement** — montant partiel accepté, refusé au-delà du solde (400 explicite).
   Le règlement est affecté aux échéances les plus anciennes (`payment_allocations`) et un
   **paiement historique** est créé dans `payments` (type « Scolarité », statut « paye »,
   `invoice_id` renseigné) pour rester visible dans les tableaux de bord.
5. **Reçu** — numéro séquentiel renvoyé dans la réponse, journalisé dans l'audit, et le
   tuteur reçoit une notification in-app + SMS.
6. **Rapprochement** — `GET /api/finance/reconciliation` liste les paiements libres ;
   `POST /api/finance/reconciliation/:paymentId` rattache un paiement à une facture du même
   élève et recalcule l'échéancier.
7. **Relances** — stades `J-7`, `J`, `J+7` calculés sur la date d'échéance. `POST
   /api/finance/dunning/run` envoie les relances manquantes (unicité `(invoice_id, stage)` :
   rejouer le traitement ne duplique rien). Désactivable par école.
8. **Caisse journalière** — ouverture avec fond de caisse, journal des encaissements du jour,
   répartition par moyen, clôture avec montant compté et **écart calculé**, export CSV.
9. **Mobile Money** — `POST /api/finance/momo/intents` crée une intention et appelle
   l'opérateur. Le webhook confirme, encaisse et génère le reçu (idempotent).
10. **Blocage optionnel des bulletins** — `blockReportsOnDebt` (désactivé par défaut) ajoute
    `debtMinor`, `reportBlocked` et `stats.bulletinsBloques` aux résultats.

## 5. Variables d'environnement Mobile Money

Aucun secret n'est stocké en base ni dans le code : les connecteurs lisent l'environnement.

```
MOMO_MTN_BASE_URL, MOMO_MTN_API_USER, MOMO_MTN_API_KEY, MOMO_MTN_SUBSCRIPTION_KEY
MOMO_AIRTEL_BASE_URL, MOMO_AIRTEL_CLIENT_ID, MOMO_AIRTEL_CLIENT_SECRET
MOMO_ORANGE_BASE_URL, MOMO_ORANGE_CLIENT_ID, MOMO_ORANGE_CLIENT_SECRET
MOMO_WEBHOOK_SECRET        # signature HMAC-SHA256 des webhooks
MOMO_ALLOW_SIMULATE=1      # autorise la confirmation manuelle même si l'opérateur est configuré
```

**Sans clés**, le connecteur fonctionne en **mode simulation** : l'intention est enregistrée,
un identifiant `SIM-…` est renvoyé, et `POST /api/finance/momo/intents/:id/simulate` (ou le
webhook non signé) confirme le paiement pour tester tout le parcours. Aucun argent ne circule.

**Sans `MOMO_WEBHOOK_SECRET` en production**, les webhooks non signés sont **refusés**
(401) : la confirmation se fait alors uniquement par l'endpoint réservé à la direction
`POST /api/finance/momo/intents/:id/simulate`. Pour autoriser explicitement un webhook non
signé (bancs d'essai), définir `MOMO_ALLOW_UNSIGNED_WEBHOOK=1`.

**Avec `MOMO_WEBHOOK_SECRET`**, chaque webhook doit porter `x-signature: sha256=<hex>` calculé
sur le corps brut ; la comparaison est faite à temps constant. La référence d'intention est
relue en base (donc rattachée à une école), le montant reçu est comparé au montant attendu
(409 si incohérent), et un rejeu est idempotent (`alreadyConfirmed`).

## 6. Sécurité et conformité

- **Cloisonnement** : chaque requête utilise `schoolScope(req.user)` ; une facture d'une autre
  école renvoie 404, y compris à l'encaissement.
- **Rôles** : les mutations exigent le rôle `admin` (403 sinon) ; un parent ne voit que les
  factures de ses enfants (`parentScope`) ; caisse, relances, rapprochement et mobile money
  sont réservés à la direction.
- **Journal d'audit** : `frais.plan_cree`, `frais.plan_modifie`, `frais.remise_creee`,
  `frais.facture_creee`, `frais.facture_annulee`, `paiement.encaisse`,
  `paiement.rapproche`, `paiement.momo_demande`, `paiement.momo_confirme`,
  `paiement.momo_echec`, `frais.relances`, `caisse.ouverture`, `caisse.cloture`,
  `finance.parametres` — avec auteur, IP et valeurs avant/après.
- **Module désactivable** : sans le module `paiements`, `/api/finance/*` répond
  `403 { code: 'module_inactif' }` (vérifié par l'audit automatique).

## 7. Vérification

```bash
npm run typecheck && npm run build
node scripts/smoke.mjs   # 31 pages (dont Paiements avancés)
node scripts/audit.mjs   # 165 vérifications (13 pour ce module)
```

Groupe d'audit « Module 2 — paiements avancés » : paramètres et connecteurs, plan de frais,
remise + facture + échéancier, paiement partiel et séquence des reçus, refus du dépassement de
solde, facture soldée + rapprochement, relances idempotentes, caisse ouverture/clôture, mobile
money simulation + webhook (montant incohérent refusé, rejeu idempotent), cloisonnement
inter-écoles, blocage réversible des bulletins, coupure du module, journal d'audit financier.
