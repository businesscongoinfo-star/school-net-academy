# Évaluation de capacité — échelle du milliard d’utilisateurs

**Date : 1 novembre 2026**  
**Périmètre :** lecture de l’architecture présente dans ce dépôt et micro-benchmark HTTP local décrit ci-dessous. Aucun test de charge de production ni test sur une base proche d’un milliard de comptes n’a été réalisé.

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

## Mise à jour — objectif et premier audit de performance (1 novembre 2026)

L’objectif précisé pour le projet est **un milliard de comptes inscrits au total**, pas un milliard de connexions simultanées. Le pic d’utilisateurs actifs et le débit visé (requêtes/s, écritures/s) restent à définir; cet objectif de comptes ne constitue pas une capacité validée.

### Optimisations livrées dans le code

- Compression HTTP des réponses textuelles avec négociation `gzip`/Brotli et `Vary: Accept-Encoding`.
- Les chunks graphiques et PDF ne sont plus préchargés depuis le HTML initial; ils restent disponibles à la demande sur leurs pages respectives.
- La vidéo de présentation de 14,4 Mo utilise `preload="none"` : le fichier n’est pas requis pour afficher l’accueil.
- Les recherches de connexion normalisent les e-mails avec `lower(email)`; un index d’expression SQLite est maintenant créé et son usage est vérifié par `EXPLAIN QUERY PLAN`.
- Des vérifications automatisées empêchent le retour de ces téléchargements initiaux, contrôlent la compression et confirment le plan d’index.

Mesure du contenu public : `GET /api/content` passe de **7 036 octets** non compressés à **2 999 octets gzip** (réduction de **57,4 %**). Le HTML d’accueil annonce maintenant sept dépendances préchargées, sans les chunks graphiques ni PDF — environ **342 Ko gzip** qui ne sont plus préchargés sur l’accueil d’après les tailles du build.

### Mesure locale, portée limitée

Un test local de 100 requêtes par URL à 20 requêtes simultanées a obtenu HTTP 200, avec p95 d’environ **67 ms** pour `/` et **38 ms** pour `/api/content` dans le sandbox. Ce n’est ni un test de production, ni une simulation d’un milliard de comptes, ni une preuve de capacité : réseau réel, volume de données, accès authentifiés, écritures et contention Supabase n’y sont pas reproduits.

## Démarrage de la migration d’architecture

La première étape est un **cadrage technique non destructif**. Aucun schéma de production ni aucune donnée n’a encore été migré.

**Choix provisoire de technologie :** PostgreSQL reste une bonne candidate pour remplacer progressivement SQLite, et Supabase peut convenir à un pilote **dans un projet dédié**. Le projet déjà lié l’utilise pour `app_state`, mais l’inspection en lecture seule a révélé 79 tables publiques, dont `dentists`, `patient_profiles`, `appointments` et des tables de cabinet; l’historique inclut aussi `create_net_sourire_schema`. Il s’agit donc d’un schéma partagé ou d’un autre domaine métier, pas d’un environnement School Net Academy clairement isolé. **Ne pas y appliquer de DDL School Net ni y créer le pilote** tant que son propriétaire, l’isolation et l’autorisation d’usage n’ont pas été confirmés. Le premier pilote doit utiliser un projet PostgreSQL dédié ou un staging explicitement approuvé, avec budget et sauvegardes vérifiés.

Le bon choix de PostgreSQL/Supabase ne garantit **pas** qu’un seul projet absorbera un milliard de comptes : plan, région, taille, concurrence, partitionnement et coût doivent être validés avant toute bascule. À titre d’ordre de grandeur seulement, 1 Ko de données et d’index par compte représente environ 1 To brut pour un milliard de comptes, avant répliques, sauvegardes, journaux et données métier; aucun prix fiable ne peut être calculé sans ces paramètres. Garder les migrations SQL et l’accès au stockage indépendants du fournisseur autant que possible afin de pouvoir évoluer vers du sharding ou du SQL distribué si les essais l’exigent.

### Vérification de la cible Supabase liée

Le projet lié indique PostgreSQL 17 en région `eu-west-2`; la base et le pooler sont signalés sains. L’inventaire des métadonnées et des colonnes a été effectué en lecture seule; aucune ligne métier ni aucun secret n’a été lu. Une seule instance apparaît accessible et aucune branche de base de données n’est listée. Le statut sain confirme la disponibilité du service, **pas** son adéquation ni l’autorisation de l’utiliser pour School Net. Aucun schéma, paramètre ou donnée n’a été modifié. Aucun staging dédié ni plan tarifaire n’est actuellement confirmé.

La migration applicative devra remplacer les lectures/écritures synchrones SQLite; un simple remplacement de connexion ne suffit pas. Les instantanés complets et le verrou global de `persist.js` ne doivent être retirés qu’après backfill vérifié, tests de cohérence, mécanisme de retour arrière et validation de restauration.

### Tranches proposées

1. **Définir la capacité et l’exploitation** : pic de connexions, RPS/écritures, répartition par établissement/région, croissance annuelle, p95/p99, disponibilité, RPO/RTO et budget cloud.
2. **Établir le modèle PostgreSQL** : identifiants de compte, clés tenant, contraintes/index, politiques d’isolation, migrations réversibles et stratégie de fichiers en stockage objet.
3. **Créer une couche de stockage asynchrone** et migrer un domaine pilote, avec tests d’intégration sur une vraie base PostgreSQL et isolation inter-tenant.
4. **Backfill contrôlé** : export cohérent de SQLite, import par lots, rapprochement des lignes et sommes de contrôle; lectures comparées avant tout basculement.
5. **Migrer progressivement les domaines métier**, puis retirer l’instantané global seulement après validation en charge et procédure de retour arrière testée.
6. **Ajouter cache et traitement asynchrone** là où les mesures le justifient, puis exécuter les tests de charge sur des données représentatives.

Prochaine étape avant toute DDL : obtenir un projet PostgreSQL School Net dédié ou l’approbation explicite d’un staging isolé, puis confirmer pooler, région, budget/plan, propriétaire des données et objectif de pic réaliste. Le projet lié actuel n’est pas validé comme cible. Les optimisations frontend et HTTP peuvent être déployées séparément; elles ne remplacent pas la migration des données.

### Validation locale

Le `npm run check` complet a réussi après ces changements : typecheck, contrôles i18n, index SQLite, build, contrôle de chargement frontend, audits (320/320), contrôles de production (16/16), réparation de schéma et test de durabilité multi-instance. Le test HTTP confirme la compression de `/api/content` (2 999 octets gzip contre 7 036 octets non compressés). Le build conserve un avertissement non bloquant sur la taille des gros chunks, dont le PDF chargé à la demande. Ces vérifications sont locales; aucune migration PostgreSQL, charge de production ni capacité à un milliard de comptes n’a été validée.
