# Inscriptions réelles et persistance des données

Ce document explique comment les données d'un établissement sont conservées, et
pourquoi une inscription doit être **publiée avant la réponse** sur Vercel.

## Le modèle

- La base de travail est un fichier **SQLite** (`DB_FILE`, `/tmp/school-net.db`
  sur Vercel).
- Sur un serveur classique (Render, VPS, poste de travail), ce fichier est
  permanent : la persistance est **locale**.
- Sur Vercel, le système de fichiers est éphémère et propre à chaque instance :
  un instantané compressé de la base est stocké dans Supabase, table
  `app_state`, colonne `payload` (base64 + gzip).

| Événement | Ce qui se passe |
| --- | --- |
| Démarrage à froid | `restore()` télécharge l'instantané et réécrit le fichier local **avant** d'ouvrir SQLite. |
| Écriture (`INSERT`, `UPDATE`, `DELETE`) | La base est marquée « modifiée », puis `flush()` publie un nouvel instantané. |
| Écriture critique (inscription, mot de passe) | `persistNow()` : la réponse attend la publication. |
| Connexion, compte inconnu | `pullLatest()` recharge l'instantané distant et réessaie une fois. |

## Règles de sécurité (à ne pas assombrir)

1. **Jamais de données fictives quand la base est partagée.** Le semis de
   démonstration n'est autorisé que si `persistenceMode() === 'local'`
   **et** `demoSeedAllowed()`. En production, la base démarre vide.
2. **Jamais de réinitialisation automatique.** `resetDatabase()` n'est appelé
   que dans le chemin de semis local : un instantané « incomplet » ne doit
   jamais effacer les établissements réels.
3. **Jamais d'écrasement d'une version plus récente.** L'instantané est une
   copie *entière* de la base. Si la version distante est supérieure à celle
   chargée par cette instance, la publication est refusée et l'instantané
   distant est rechargé : mieux vaut perdre une écriture locale (souvent une
   session) que les données d'un autre utilisateur.
4. **Les écritures critiques attendent la publication** : inscription,
   création d'établissement par la plateforme, réinitialisation et changement
   de mot de passe.

## Pourquoi un compte créé disparaissait

Symptôme observé en production : l'inscription réussit, l'école travaille
quelques minutes, puis le compte est déconnecté et la connexion répond
« identifiants incorrects » — comme si l'établissement n'avait jamais existé.

Cause réelle (identifiée et corrigée) : **la base locale était ouverte avant la
fin de la restauration de l'instantané**. Le fichier restauré était bien écrit
sur le disque, mais le processus continuait de lire une base vide (handle ouvert
sur l'ancien fichier). Au démarrage suivant, cette base vide était publiée à la
place du bon instantané : l'établissement entier disparaissait.

Trois correctifs, tous vérifiés par un test automatisé :

1. **Restauration sûre** — `restore()` referme la base ouverte (`closeDatabase()`)
   avant d'écrire le fichier restauré (voir `server/db.js` et `server/persist.js`).
2. **Garde-fou anti-écrasement** — si la restauration n'a pas abouti alors qu'un
   instantané existe déjà, la publication est **refusée** : mieux vaut refuser
   une écriture que d'effacer les données d'un établissement.
3. **Verrou d'écriture inter-instances** — un seul serveur publie à la fois
   (bail `app_locks` / `claim_lock` dans Supabase, migration
   `supabase/migrations/20261211000001_app_write_lease.sql`). Avant chaque
   écriture, l'instance repart de l'instantané le plus récent, et la réponse
   HTTP n'est envoyée **qu'après** la publication confirmée. Si la publication
   échoue, le client reçoit `503 PERSISTANCE_NON_CONFIREE` au lieu d'un faux
   « c'est enregistré ».

Le test `npm run check:durability` reproduit exactement le scénario : deux
instances partagent le même instantané, l'inscription se fait sur l'une, la
connexion sur l'autre, puis un redémarrage complet — le compte et
l'établissement doivent toujours être là.

## Roue de secours : revenir à une sauvegarde précédente

Chaque publication réussie laisse une copie sous l'identifiant
`main#<version>` (les 10 dernières sont conservées, purge automatique). Rien
n'est lu automatiquement : c'est une sécurité en cas d'écrasement accidentel.

Depuis le tableau de bord SQL de Supabase, pour revenir à la version `V` :

```sql
-- 1. vérifier les versions disponibles
select id, version, updated_at, length(payload) as taille
  from app_state
 where id like 'main#%'
 order by version desc;

-- 2. remettre la copie choisie en production (version relancée pour forcer
--    la restauration au prochain démarrage)
update app_state as cible
   set payload = copie.payload,
       version = (extract(epoch from now()) * 1000)::bigint,
       updated_at = now()
  from app_state as copie
 where cible.id = 'main'
   and copie.id = 'main#V';
```

L'instance suivante restaure cette version au démarrage ; les instances déjà
chaudes la reprennent à la première écriture (remise à niveau sous verrou).

## Sessions : pas de déconnexion surprise

Une déconnexion ne doit **jamais** être silencieuse. Trois garde-fous :

1. **Le serveur** (`SESSION_MODE=stateless`, recommandé en serverless) signe le
   jeton avec `SESSION_SECRET` : la session ne dépend plus d'une ligne en base,
   donc elle survit au changement d'instance. Si le compte est absent de
   l'instance, `requireAuth` recharge l'instantané distant et réessaie.
2. **Le client** ne déconnecte plus sur un `401` isolé : la session est d'abord
   confirmée par `GET /auth/me`. Seule une confirmation négative déclenche la
   sortie.
3. **Le retour** : l'écran de connexion explique (« Votre session a expiré… vos
   données sont conservées ») et préremplit l'adresse utilisée. Au chargement de
   l'application, `/auth/me` est réessayé avant de considérer la session perdue.

Pour une durée de session plus longue, `SESSION_DAYS` (30 jours) dans
`server/auth.js` — les cookies suivent la même durée.

## Diagnostiquer

`GET /api/health` renvoie :

```json
{
  "persistence": "supabase",
  "snapshot": { "version": 1796972922293, "lastSyncAt": "…", "error": null },
  "boot": { "steps": { "restore": { "mode": "supabase", "version": 1796972168761 },
                       "seed": "absent (production)", "flush": { "saved": true } } }
}
```

- `snapshot.error` contenant « instantané distant plus récent » = une autre
  instance a publié des données ; la connexion suivante repart de la bonne
  version.
- `boot.steps.seed` doit être absent ou « aucune donnée de démonstration » en
  production. Une valeur « réparée » sur un serveur de production signale une
  version ancienne du code : mettre à jour.

## Servir un établissement réel sans quota

Vercel limite les déploiements créés par l'API (100 / 24 h sur le plan
gratuit). Pour une école en production, un serveur Node avec disque (Render,
Railway, VPS) supprime cette limite et la latence de restauration : le fichier
SQLite y est permanent, la persistance Supabase devient optionnelle.
