# Déploiement Render — gratuit, sans quota de déploiement

Render héberge l'application telle quelle (serveur Node + SQLite + interface
compilée), sans la limite de 100 déploiements par jour de Vercel. C'est
l'alternative recommandée quand Vercel bloque.

## Ce qui est déjà prêt dans le dépôt

`render.yaml` décrit le service : `npm ci && npm run build`, puis `npm start`
(le serveur sert l'API **et** l'interface sur le même port), avec
`/api/health` comme sonde de santé.

## Mise en ligne, en 4 étapes

1. **Créer le service** — sur [render.com](https://render.com), connectez le
   dépôt GitHub `businesscongoinfo-star/school-net-academy`, puis
   **New → Blueprint** : Render lit `render.yaml` et propose le service
   `school-net-academy` (plan *Free*).
2. **Renseigner les variables secrètes** (Render les demande à la création) :

   | Variable | Valeur |
   | --- | --- |
   | `SUPERADMIN_EMAIL` | votre adresse (super administration) |
   | `SUPERADMIN_PASSWORD` | un mot de passe fort, choisi par vous |
   | `SUPABASE_URL` | `https://sskqhiyebnlvdntmmhjb.supabase.co` (même projet que Vercel) |
   | `SUPABASE_SERVICE_ROLE_KEY` | la clé « service_role » du projet Supabase (Vercel → Settings → Environment Variables) |

   `SESSION_SECRET` est généré automatiquement par Render, et `SESSION_MODE=stateless`
   rend les sessions indépendantes de la base : un redémarrage ne déconnecte personne.
3. **Déployer** — Render construit et démarre (~3 min). L'adresse est
   `https://school-net-academy.onrender.com`.
4. **Retrouver vos données** — avec `SNAPSHOT_ID=main` (valeur par défaut du
   blueprint), le service restaure l'instantané Supabase existant : l'école, ses
   élèves, ses classes, ses paiements et ses comptes sont là dès le premier
   démarrage. Les variables `SUPERADMIN_*` ne servent qu'en l'absence
   d'instantané ; elles peuvent être laissées telles quelles.

## Où vivent les données

| Plan | Disque | Persistance des données |
| --- | --- | --- |
| **Free** | éphémère (`/tmp`) | instantané Supabase (`SNAPSHOT_ID=main`, celui de l'école) — sûr depuis le correctif « ne plus perdre les données » |
| Starter ou plus | disque persistant | fichier SQLite sur disque : aucune dépendance à Supabase |

Le plan gratuit utilise donc `DB_FILE=/tmp/school-net.db` + Supabase, comme
Vercel. Le blueprint pointe volontairement sur l'instantané `main` : c'est
celui qui contient l'établissement. Deux instances qui partageraient le même
instantané ne peuvent pas se marcher dessus (bail d'écriture + refus de publier
un état plus ancien, voir `server/persist.js`) ; pour un environnement de test,
préférez un identifiant distinct, par exemple `SNAPSHOT_ID=render`.

L'adresse publique n'a pas à être saisie : Render expose
`RENDER_EXTERNAL_URL`, que le serveur reprend automatiquement comme `APP_URL`
(liens des e-mails, notifications). Voir `server/env.js`.

Pour passer au disque persistant (7 $/mois, hors offre gratuite) : décommentez
le bloc `disk` de `render.yaml`, passez `DB_FILE` à
`/var/data/school-net.db` et supprimez `SUPABASE_*` — la base devient un simple
fichier sur disque.

## Bon à savoir sur le plan gratuit

- Le service **s'endort après 15 minutes** sans visite : la première requête
  suivante prend 30 à 60 s (écran de chargement normal). Un moniteur gratuit
  (UptimeRobot, 5 min) suffit à le garder éveillé.
- Les redémarrages et redéploiements conservent les données grâce à
  l'instantané Supabase.
- HTTPS et nom de domaine `*.onrender.com` sont inclus ; un domaine personnel
  s'ajoute dans **Settings → Custom Domains**.

## Vérifier après la mise en ligne

```bash
curl https://VOTRE-SERVICE.onrender.com/api/health
```

- `"persistence": "supabase"` et `"snapshot": {"version": …, "error": null}`
- `"boot": {"steps": {"seed": …}}` : **aucune** mention de démonstration
- Puis : inscription d'un établissement, déconnexion, connexion → le compte
  doit être retrouvé (c'est précisément ce qui échouait avant le correctif).
