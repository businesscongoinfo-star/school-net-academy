# SasPay — intégration en préparation, non active

SasPay reste désactivé dans le catalogue : le code actuel ne lance pas de paiement SasPay et ne doit pas être activé avec une clé en production. `server/saspay.js` contient uniquement des contrôles de base, testés sans réseau (`node scripts/check-saspay.mjs`). Ils ne constituent **pas** une intégration utilisable.

## Périmètre demandé

Abonnements, frais de scolarité et frais d'admission, ainsi que tout autre parcours payant à inventorier et raccorder explicitement. Les paiements existants ne doivent pas être interrompus. Les retraits restent manuels. Aucune modification des factures, soldes ou reçus ne doit intervenir avant confirmation externe.

## Travail nécessaire avant activation

- Inventorier chaque parcours payant et son modèle comptable, en particulier les conversions entre unités majeures et mineures.
- Implémenter la création de sessions hébergées avec intention durable préalable, idempotence, traitement des erreurs/réponses inconnues et reprise après interruption ; ne jamais créer une seconde transaction à l'aveugle après un délai dépassé.
- Déterminer les pays et devises réellement couverts pour chaque établissement auprès de SasPay. Ne jamais supposer que le Congo-Brazzaville est couvert sur la base de la présence de la RDC.
- Imposer `DEDUCTED`, vérifier en situation réelle que les frais sont déduits du marchand et que le parent ne les paie pas ; enregistrer séparément montant facturé, frais et montant net. Vérifier les modalités commerciales de reversement aux établissements.
- Vérifier la signature HMAC du corps brut et l'horodatage du webhook ; associer transaction et intention de façon non ambiguë ; revérifier côté serveur le statut, l'identifiant, le montant, la devise et le mode des frais. La fonction de contrôle locale suppose que ces champs sont effectivement retournés par l'endpoint de vérification : confirmer cela sur le bac à sable avant de s'y fier.
- Rapprocher de manière atomique et idempotente le paiement, la facture ou admission, les allocations, le reçu et le portefeuille ; verrouiller aussi les écritures partagées et vérifier la reprise en cas d'interruption. Ne jamais confirmer sur simple retour du navigateur.
- Tester refus, expiration, doublons, rejeux, paiements simultanés, perte de réseau, montant/devise incorrects, redémarrage et cohérence multi-instance avec un serveur SasPay simulé, puis effectuer des essais sandbox de bout en bout. Les tests locaux ne prouvent pas l'interopérabilité réelle.
- Prévoir la configuration secrète côté serveur Render et le webhook dans le tableau de bord SasPay, sans jamais exposer ou envoyer les secrets en conversation. Passer en production uniquement après validation du compte marchand, des pays, des frais et des essais.

Documentation officielle : https://docs.saspay.me/quickstart et https://docs.saspay.me/api-reference/webhooks
