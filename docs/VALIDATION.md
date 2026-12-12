# Validation — 12 décembre 2026

État vérifié de la plateforme après les corrections d'inscription, de session et
de persistance. Deux niveaux : l'audit fonctionnel complet, et un parcours
« conditions de production » rejoué sur une base neuve.

```
npm run check
→ typecheck + build + smoke + audit          254/254 vérifications réussies
→ scripts/check-production.mjs                10/10 vérifications de production
```

## 1. Audit fonctionnel — 254/254

Couvre l'authentification, les référentiels, élèves, classes, enseignants,
admissions, paiements et finance, notes et bulletins (dont le modèle par pays),
cours, annonces, emplois du temps, bibliothèque, présences, cartes scolaires,
notifications et e-mails, support, supervision, plateforme multi-établissements,
isolation entre écoles, l'équipe et les rôles du personnel (14 rôles, création
d'accès, suspension, régénération de mot de passe, cloisonnement des domaines),
la cantine (menus, abonnements, pointage idempotent, recettes), et les contrôles
de sécurité des données ajoutés cette semaine :

- **modèle de bulletin par pays** (bascule /20 → /10 : seuil, périodes, en-tête) ;
- **session absente → 401 explicite** (message clair, jamais une déconnexion muette).

## 2. Parcours de production — 10/10

Instance réelle (`NODE_ENV=production`, session sans état, base neuve) :

| # | Vérification | Résultat |
| --- | --- | --- |
| 1 | Démarrage à froid | base vide : 0 élève, 0 classe |
| 2 | Semis de démonstration | non déclenché |
| 3 | Inscription d'un établissement | 201 |
| 4 | Session après inscription | `/api/auth/me` → 200 |
| 5 | Déconnexion explicite | 200 |
| 6 | Accès sans cookie | 401 « Votre session a expiré… vos données sont conservées » |
| 7 | Reconnexion | 200 |
| 8 | Redémarrage complet du serveur | session toujours valide (200) |
| 9 | Compte après redémarrage | connexion 200 |
| 10 | Données fictives après redémarrage | aucune |

## 3. Ce que ces contrôles prouvent

- Un établissement qui s'inscrit **retrouve son compte** après déconnexion et
  après redémarrage du serveur.
- **Aucune donnée fictive** n'est créée en production, et rien n'efface les
  données réelles au démarrage.
- Une session valide **n'est plus fermée** par un incident passager ; si elle
  expire vraiment, l'utilisateur est prévenu et son adresse est préremplie.

## 4. Production

Déploiement `dpl_5oPaUhQjrfouResNZbFvLg3F3z7a` — commit `229ee02` — **READY**,
alias `school-net-academy.vercel.app`.

Contrôles effectués sur la production après déploiement :

| Contrôle | Résultat |
| --- | --- |
| `/api/health` → `build` | `229ee02` (version corrigée) |
| `boot.steps.seed` | **absent** — aucun semis de démonstration |
| `boot.steps.purgeDemo` | « aucune donnée de démonstration » |
| Élèves / classes / enseignants au démarrage | **0 / 0 / 0** |
| `snapshot.error` | `null` (instantané sain) |
| `/api/public/schools` | annuaire vide, cohérent avec une base neuve |
| Page `/connexion` | **plus aucun bloc « Connexion démo »** |
| `/manifest.webmanifest` | PWA complète (icônes 192/512/maskable, raccourcis) |

Reste à faire par l'établissement : ouvrir `/inscription`, créer son espace,
puis se connecter — le parcours est validé par les 10 contrôles de production
ci-dessus (base neuve, inscription, reconnexion, redémarrage).

Alternative d'hébergement : `render.yaml` est prêt (plan gratuit, session sans
état, instantané dédié `SNAPSHOT_ID=render`) — voir
[`DEPLOIEMENT_RENDER.md`](DEPLOIEMENT_RENDER.md).


## 5. Durabilité inter-instances (correctif « compte disparu »)

`npm run check:durability` démarre un faux PostgREST et trois instances de
l'application : deux simultanées, une après redémarrage complet. Résultat :

| Contrôle | Résultat |
| --- | --- |
| Persistance distante active sur les deux instances | ✔ |
| Inscription acceptée (`POST /api/platform/signup`) | ✔ 201 |
| Connexion sur l'**autre** instance (état périmé) | ✔ compte reconnu |
| Session valide sur cette instance (`/api/auth/me`) | ✔ établissement correct |
| Instantané restauré après redémarrage | ✔ |
| Connexion après redémarrage complet | ✔ compte toujours présent |
| Verrou d'écriture actif (`claim_lock`) | ✔ |
| Copies d'historique des sauvegardes | ✔ |
| Classe, enseignant, 3 élèves créés | ✔ |
| Note, présences, paiement saisis | ✔ |
| Toutes ces données après redémarrage | ✔ (1 classe, 1 enseignant, 3 élèves, 3 présences, 1 paiement, 1 note) |

Cause corrigée : la base était ouverte avant la fin de la restauration (le
processus lisait un fichier vide, puis publiait cet état vide). Voir
[`PERSISTANCE_ET_INSCRIPTION.md`](PERSISTANCE_ET_INSCRIPTION.md).

## 5. Dernier passage — 12 décembre 2026 (UTC)

```
npm run check
→ typecheck + build + smoke + audit          254/254 vérifications réussies
→ scripts/check-production.mjs                10/10 vérifications de production
→ durabilité inter-instances                 OK
```

Contrôles ajoutés depuis le passage précédent :

| Domaine | Vérification |
|---|---|
| Équipe & accès | `/api/team` expose le canal e-mail et le lien de connexion |
| Équipe & accès | création d'un membre → nom + lien + mot de passe provisoire |
| Équipe & accès | lien d'accès à usage unique → mot de passe choisi → connexion réelle |
| Équipe & accès | lien non réutilisable ; refusé pour un compte suspendu |
| Diagnostic | `/api/diagnostics/self` : rôle, école, colonnes, tables cantine, modules, e-mail |
| Diagnostic | activation du module cantine par la direction ; refus (403) pour un enseignant |
| Données | `/api/export/proof` : compteurs réels > 0 et garde-fou de publication |
| Données | `/api/export/reload-check` : rechargement depuis l'instantané → `identical: true` |
| Sécurité | `/api/auth/forgot` : réponse neutre, aucune fuite de l'existence du compte |

### État de mise en production (au 12 décembre 2026, 00:26 UTC)

- Production : `https://school-net-academy.vercel.app`, build **`1b12380`**.
- `main` : **`4de86dd`** (PR #45), soit trois correctifs de plus **prêts mais non
  déployés** (#43 transmission des accès, #44 lien d'accès, #45 preuve
  d'enregistrement).
- Cause : quota Vercel du plan gratuit (100 déploiements / 24 h) épuisé —
  `create_deployment` répond `402 api-deployments-free-per-day`. Le déploiement
  partira dès qu'un créneau se libère, sans autre action.
- Données vérifiées intactes : élèves 1, classes 1, enseignants 4, comptes 3,
  instantané publié à 00:23, `flush: saved`.
