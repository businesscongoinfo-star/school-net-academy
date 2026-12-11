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
