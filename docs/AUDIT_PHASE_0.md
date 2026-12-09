# Phase 0 — Audit technique de School Net Academy

> Rapport produit le 9 décembre 2026, sur la branche `arena/ccb67a6c-school-net-academy`
> (commit `b294141`), en production sur <https://school-net-academy.vercel.app>.
> **Aucun fichier de code n'a été modifié** : ce document est le seul ajout.

---

## 1. Socle technique

| Élément | Constat |
| --- | --- |
| Langage | JavaScript (ESM) côté serveur, TypeScript côté client |
| Runtime | Node.js ≥ 22.5 — **Node 26.x** sur Vercel |
| Frontend | **React 19.3**, **TypeScript 7**, **Vite 8**, **React Router 7** (SPA, routes chargées à la demande), **TanStack Query 5**, Recharts 3, lucide-react |
| Backend | **Express 4.22** exposé en une seule fonction serverless (`api/index.js`, 1 Go, 60 s max) |
| Base de données | **SQLite** via le module natif `node:sqlite` (encore marqué expérimental par Node) |
| Persistance réelle | Instantané compressé (base64 + zlib) stocké dans **Supabase**, table `app_state`, réécrit au démarrage et après chaque écriture (avec temporisation) |
| Hébergement | **Vercel**, région `iad1`, projet `school-net-academy` (team `pharma-flow1`) |
| Tests | `scripts/smoke.mjs` (rendu SSR de 30 pages) et `scripts/audit.mjs` (140 vérifications d'API) |
| Typographie / ressources | Polices **auto-hébergées** (Inter, Sora), aucune dépendance CDN |
| PWA | `manifest.webmanifest` + `sw.js` (coquille hors-ligne, pas de file d'écritures) |

**Volume** : ~8 300 lignes serveur (24 modules de routes, **115 points d'entrée API**),
~18 000 lignes client (27 pages, 17 composants), **27 tables SQL**.

### Architecture des dossiers

```
api/index.js              point d'entrée serverless (réécrit /api/<chemin> → /api?__p=<chemin>)
server/
  app.js                  application Express, middlewares, montage des routeurs
  auth.js                 sessions, hachage scrypt, cookies, rôles, requireRole
  db.js                   schéma SQLite, migrations par colonnes, index
  persist.js              restauration / sauvegarde de l'instantané Supabase
  supabase.js             client REST Supabase, journalisation
  platform.js             notifications, SMS, e-mails, abonnements, impersonation
  mailer.js               e-mails réels (Resend/SMTP) + file d'attente
  privacy.js              cloisonnement des champs par rôle (enseignant)
  routes/                 24 routeurs : auth, students, classes, teachers, admissions,
                          payments, grades, attendance, cards, verify, courses, announcements,
                          schedules, library, analytics, search, data, platform, …
web/src/
  App.tsx                 routes + gardes (RequireAuth, AccessGate, RoleGate, PlatformGate)
  pages/                  27 pages (Landing, Login, Dashboard, Students, Payments, Results…)
  components/             17 composants (AppShell/sidebar, palette ⌘K, carte scolaire, toasts…)
  lib/                    api, auth, permissions, format, labels, types, countries, nfc…
  styles.css              design system complet (aucun framework CSS)
scripts/                  audit.mjs, smoke.mjs, seed, build d'instantané, ensure-build
docs/                     site de démonstration statique
```

---

## 2. Authentification et rôles

**Ce qui existe**
- Connexion e-mail / mot de passe, **hachage scrypt** + comparaison à temps constant.
- Cookie de session `sna_session` (`HttpOnly`, `SameSite=Lax`, 7 jours), table `sessions`
  (ou jeton signé HMAC en mode sans état).
- Limitation : 8 tentatives / 5 minutes par e-mail (en mémoire).
- Réinitialisation de mot de passe par jeton (`password_resets`), miroir Supabase Auth,
  connexion sociale Google/Facebook (activée si `GOOGLE_CLIENT_ID` / `FACEBOOK_APP_ID`).
- Espace super administrateur séparé (`platform_role`), **impersonation** d'une école
  (`impersonation_tokens`), abonnements et blocage à l'expiration de l'essai.

**Rôles réellement modélisés** : `admin`, `teacher`, `parent` (contrainte `CHECK` sur `users.role`),
plus `platform_role` pour la plateforme. **Les 7 rôles demandés n'existent pas encore.**

| Rôle demandé | État actuel | Équivalent actuel |
| --- | --- | --- |
| `super_admin` | ✅ partiel (`platform_role`) | super administrateur |
| `proprietaire_ecole` | ❌ | confondu avec `admin` |
| `directeur` | ❌ | confondu avec `admin` |
| `secretaire` | ❌ | confondu avec `admin` |
| `enseignant` | ✅ | `teacher` |
| `parent` | ✅ | `parent` |
| `eleve` | ❌ | — |

**Autorisation** : `requireRole(...)` sur une partie des routeurs, gardes d'interface
(`RoleGate`) pour les pages, et un cloisonnement de champs côté API pour les enseignants
(`server/privacy.js`). Il n'existe **pas** de couche de politiques centralisée
(du type `can(user, action, resource)`).

---

## 3. Modèles de données (27 tables)

| Domaine | Tables | `school_id` / `tenant_id` |
| --- | --- | --- |
| Plateforme | `tenants`, `subscriptions`, `newsletter_subscribers`, `newsletter_campaigns`, `app_settings` | `tenants.id` (référence) |
| Comptes | `users`, `sessions`, `password_resets`, `impersonation_tokens` | `users.tenant_id` ✅ |
| Scolarité | `students`, `classes`, `teachers`, `admissions` | `students.tenant_id` **présent mais jamais filtré** ; les autres : **aucun** |
| Finances | `payments` | ❌ |
| Pédagogie | `grades`, `attendance`, `courses`, `schedules`, `announcements`, `books`, `loans` | ❌ |
| Universitaire | `faculties`, `programs`, `course_units` | ❌ |
| Communication | `notifications`, `sms_outbox`, `email_outbox` | `sms_outbox.tenant_id` ✅, `notifications` partiel |

**Point critique** : le `tenantGate` de `server/app.js` ne vérifie que la validité de
l'abonnement — il **ne filtre aucune requête par école**. Deux établissements inscrits
partagent donc les mêmes classes, élèves, notes et paiements.

---

## 4. État des fonctionnalités

### 4.1 Opérationnel

| Module | Détail |
| --- | --- |
| Tableau de bord | indicateurs direction / enseignant / parent, activité récente |
| Élèves & étudiants | CRUD complet, photo, import CSV, exports CSV, score de risque |
| Classes / enseignants | CRUD, effectifs, matières, taux de remplissage |
| Admissions | demandes, workflow, conversion en élève inscrit |
| Paiements | CRUD, méthodes (espèces, Mobile Money, virement…), reçus référencés |
| Notes & résultats | saisie, coefficients, moyennes pondérées, bulletin imprimable (PDF via navigateur) |
| Présences | pointage manuel, scan QR / Code 128 / NFC, historique |
| Cartes scolaires | émission automatique, recto/verso imprimable, QR de vérification public |
| Universitaire | facultés, filières LMD, unités d'enseignement, emplois du temps |
| Emploi du temps | séances, **détection de conflits** salle/enseignant/horaire |
| Bibliothèque | catalogue, prêts, retards |
| Cours en ligne | catalogue de cours (titre, niveau, statut, nombre de leçons) |
| Annonces | ciblage parents / enseignants / élèves, brouillon ou publié |
| Communication | notifications in-app, e-mails (Resend/SMTP), SMS (API HTTP ou simulation) |
| Recherche globale | palette ⌘K, API `/search` filtrée par rôle |
| Rapports | indicateurs, séries sur 6 mois, performance par classe, export |
| Plateforme | inscription d'une école, abonnements, super administration, newsletter, IA |

### 4.2 Partiel

| Module | Ce qui manque |
| --- | --- |
| Multi-écoles | `tenants` existe, mais **aucune isolation des données métier** |
| Rôles | 3 rôles sur 7 ; pas de `secretaire`, `directeur`, `proprietaire_ecole`, `eleve` |
| Notifications parents | envoyées à l'inscription et au paiement, **pas sur absence/retard** |
| Reçus / factures | référence `P-2026-001` calculée par `COUNT(*)` → **non garantie sans trou** en cas de suppression ou de concurrence ; pas de PDF serveur |
| Cours en ligne | métadonnées seulement : **aucun dépôt de support ni de devoir** |
| Bulletins | impression navigateur, **pas de validation par le directeur** avant publication |
| Mobile Money | simple libellé de méthode de paiement : **aucune intégration API** (MTN, Airtel, Orange) |
| SMS | envoi via une API HTTP générique ; **pas de connecteur opérateur** |
| Sauvegardes | un seul instantané global, réécrit après écriture : **pas de sauvegarde quotidienne versionnée ni de restauration testée** |
| Mode dégradé | coquille PWA en cache, **pas de file d'attente d'écritures hors-ligne** |
| Données sensibles | photos et pièces d'identité en clair (data URL), **aucun chiffrement, aucun document d'identité stocké** |

### 4.3 Absent

- **Journal d'audit** (utilisateur, action, date, IP, ancienne → nouvelle valeur) : inexistant.
- **Cantine** : inscription aux repas, pointage au réfectoire, facturation mensuelle.
- **Accusés de lecture** des communiqués.
- **Pièce d'identité** (type, numéro, image) dans le dossier élève.
- **Échéanciers** et paiements partiels structurés (seulement plusieurs lignes de paiement).
- **Relances automatiques** des impayés (le SMS de paiement existe, pas la relance).
- **Consentement parental** et durées de conservation formalisées.
- **PDF générés côté serveur** (cartes, reçus, factures, bulletins).

---

## 5. Sécurité — constats classés

| Gravité | Constat | Impact |
| --- | --- | --- |
| **Critique** | Aucune isolation par école sur les données métier | une école voit les élèves et paiements d'une autre |
| **Élevée** | 3 rôles au lieu de 7, pas de couche de politiques centralisée | cloisonnement partiel, dépendant de chaque routeur |
| **Élevée** | Aucun journal d'audit | aucune traçabilité des actions sensibles |
| **Élevée** | Photos et documents en clair, sans restriction d'accès dédiée | fuite en cas d'export ou de sauvegarde compromise |
| **Moyenne** | Numérotation des reçus par `COUNT(*)` | doublons ou trous de numérotation |
| **Moyenne** | Limitations de débit en mémoire (connexion, vérification de carte) | réinitialisées à chaque démarrage à froid |
| **Moyenne** | Sauvegarde unique non versionnée | perte de données en cas d'écrasement concurrent |
| **Moyenne** | Pas de jeton CSRF explicite (atténué par `SameSite=Lax`) ni de CSP | défense en profondeur incomplète |
| **Faible** | `node:sqlite` marqué expérimental | risque de rupture lors d'une montée de version Node |

**Points solides existants** : scrypt + comparaison à temps constant, cookie `HttpOnly`,
en-têtes de sécurité (HSTS, `nosniff`, `Referrer-Policy`, `X-Frame-Options`, `Permissions-Policy`),
vérification publique de carte sans donnée sensible et limitée en débit, secrets en variables
d'environnement (aucune clé dans le code), audit automatisé de 140 vérifications.

---

## 6. Ce que la phase 1 devra trancher (avant d'écrire du code)

1. **Isolation** : ajouter `school_id` sur **15 tables métier**, indexer, et filtrer toutes les
   requêtes par le middleware (`req.schoolId`), avec un test d'accès croisé entre deux écoles.
2. **Rôles** : remplacer la contrainte `CHECK` par 7 rôles + table de politiques, et **migrer**
   les comptes existants (`admin` → `proprietaire_ecole`).
3. **Audit** : table `audit_log` (acteur, action, ressource, avant/après, IP, horodatage) alimentée
   par un middleware d'écriture.
4. **Sauvegarde** : instantané par école ou export complet planifié, avec procédure de restauration.

### Questions ouvertes

1. **Base cible** : conserve-t-on SQLite + instantané Supabase (simple, mais sauvegardes et
   requêtes concurrentes limitées), ou bascule-t-on sur **PostgreSQL Supabase** avec une table
   par entité et `school_id` partout (recommandé pour le multi-écoles, mais migration lourde) ?
2. **Données existantes** (238 élèves, 9 classes, paiements, 20 comptes) : à rattacher à quelle
   école ? Je propose un tenant « École de démonstration » et la conservation du compte
   `businesscongo.inf@gmail.com` en `super_admin`.
3. **Accès multi-écoles** : une école = un sous-domaine (`ecole-x.…`) ou un chemin (`/e/ecole-x`) ?
   Le sous-domaine est plus propre mais demande un domaine personnalisé.
4. **Rôles actuels** : les comptes `admin` deviennent-ils tous `proprietaire_ecole`
   (recommandé) ou certains `directeur` / `secretaire` ?
5. **Fournisseurs réels** : quelles clés pour **MTN MoMo**, **Airtel Money**, **Orange Money**,
   SMS opérateur et WhatsApp Business ? Sans elles, je livre l'intégration derrière une interface
   abstraite commutable, avec un mode simulation explicite.
6. **PDF serveur** : acceptez-vous l'ajout d'une bibliothèque de génération PDF côté serveur
   (`pdfkit`, ~1 Mo) — nécessaire pour des cartes, reçus et bulletins identiques à l'impression ?
7. **Conservation et consentement** : durées souhaitées (ex. 5 ans après départ de l'élève) et
   texte de consentement parental à valider.

---

## 7. Proposition d'exécution de la phase 1

| Étape | Livrable | Risque |
| --- | --- | --- |
| 1.1 | Migration `school_id` sur les tables métier + backfill sur l'école de démonstration | moyen (données de production) |
| 1.2 | Middleware `schoolScope` + filtrage systématique + tests croisés | faible |
| 1.3 | 7 rôles + table `role_permissions` + `requirePermission` | moyen (migration des comptes) |
| 1.4 | `audit_log` + journalisation des écritures + écran de consultation | faible |
| 1.5 | Tests d'accès automatisés par rôle et par école (ajoutés à `scripts/audit.mjs`) | faible |

J'attends votre validation et vos réponses aux 7 questions avant de toucher au code.
