# Évaluation de capacité — échelle du milliard d’utilisateurs

**Date : 1 novembre 2026**  
**Périmètre :** lecture de l’architecture présente dans ce dépôt. Aucun test de charge ni benchmark n’a été réalisé pour cette évaluation.

## Conclusion

La capacité à servir un milliard d’utilisateurs **n’est pas démontrée** et ne peut pas être déduite du nombre actuel de routes ou du cloisonnement par établissement. L’architecture est un monolithe Node/Express avec une base SQLite synchrone et une réplication de l’état sous forme d’instantané complet. Elle ne constitue pas une architecture horizontale pour un tel volume.

Cette conclusion ne donne pas non plus un seuil chiffré de capacité : il faudrait d’abord mesurer des scénarios réalistes, les volumes de données, la concurrence, les pics et les objectifs de latence.

## Limites observables dans le code

| Domaine | État actuel | Conséquence à grande échelle |
|---|---|---|
| Base métier | `server/db.js` utilise `node:sqlite` via `DatabaseSync`, sur un fichier SQLite partagé. | Écritures sérialisées et limites de stockage/connexion d’un fichier unique; pas de partitionnement horizontal intégré. |
| Persistance multi-instance | `server/persist.js` restaure et publie un instantané compressé de la base entière dans `app_state`; les écritures prennent un verrou partagé et vérifient une version. | Le coût et le volume de réplication croissent avec toute la base; verrou et publication deviennent des points de contention. |
| Déploiement | `server/app.js` sert une application monolithique; `server/index.js` exécute aussi un minuteur local, tandis que Vercel utilise un cron. | La coordination est applicative; les tâches et requêtes ne sont pas partitionnées par école, région ou plage de données. |
| Fichiers | Les pièces d’admission et les documents étudiants sont sérialisés en data URLs base64 dans SQLite (`admission_documents`, `student_portal_documents`). | Les fichiers augmentent la taille de la base et de chaque instantané; le stockage et la livraison de grands volumes ne sont pas délégués à un stockage objet/CDN. |
| Cloisonnement | Les routes utilisent `school_id`, des périmètres d’accès et des index; la séparation est principalement appliquée par l’application. | Toute nouvelle requête doit rester correctement filtrée; le code ne fournit pas à lui seul une isolation distribuée ou une gouvernance de données à cette échelle. |
| Planification | Le travail d’absence parcourt les établissements activés et leur emploi du temps depuis le processus Node ou le cron. | La fréquence et les limites par lot conviennent à un traitement borné, mais ne remplacent pas une file partitionnée, monitorée et reprise à grande échelle. |
| Notifications | Les notifications passent par des fonctions applicatives, des fournisseurs externes et des files/outboxes présentes dans la base. | Les quotas fournisseurs, reprises, idempotence et retard de livraison nécessiteraient une capacité de traitement indépendante et mesurée. |

## Écarts à traiter avant toute affirmation de capacité

1. **Définir le workload** : utilisateurs inscrits vs actifs, requêtes/s, écritures/s, établissements, croissance des fichiers, distribution géographique, pics saisonniers, p95/p99 et objectifs de disponibilité.
2. **Mesurer le système actuel** : tests de charge reproductibles, jeux de données réalistes et tests de défaillance; mesurer notamment la latence des écritures, le temps de restauration/publication et la contention du verrou.
3. **Séparer les fichiers** : stockage objet privé avec URL temporaires, contrôle d’accès côté API, antivirus/validation, CDN seulement pour les contenus explicitement publics.
4. **Remplacer l’instantané global** : migration vers une base transactionnelle de production conçue pour la concurrence, avec clés de tenant explicites, index composés, migrations, sauvegardes incrémentales et stratégie de restauration vérifiée.
5. **Découpler le travail asynchrone** : outbox transactionnelle et file durable partitionnée pour les notifications, tâches planifiées, reprises, limites et observabilité.
6. **Préparer la distribution** : services stateless, pools de connexions, lectures répliquées/cache lorsque cohérent, partitionnement/sharding par tenant ou région, recherche et analytique séparées du chemin transactionnel.
7. **Valider l’exploitation** : isolation inter-tenant, chiffrement, contrôle des accès opérateurs, résidence/rétention des données, sauvegarde inter-région, reprise après sinistre, alertes et tests de bascule.

## Décision

À ce stade, il faut décrire School Net Academy comme une plateforme multi-établissements dont la capacité dépend de la configuration et des tests réalisés. **Ne pas annoncer une capacité d’un milliard d’utilisateurs** avant une refonte adaptée et des tests de charge indépendants reproduisant les objectifs définis.
