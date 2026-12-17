# Revue Super Admin et rôles — School Net Academy

> État du dépôt au 1er novembre 2026. Revue du code et des contrôles automatisés; ce document ne certifie pas le déploiement Render ni les comptes fournisseur réels.

## Super administration : rôles disponibles

Les rôles de plateforme sont distincts des rôles des établissements. Les 13 espaces de l'interface sont : vue d'ensemble, établissements, modules, santé, support, audit, équipe, abonnements, newsletter, SMS, intégrations, site public et paiements/pays.

| Rôle plateforme | Espaces visibles | Périmètre principal |
| --- | --- | --- |
| `owner` — Propriétaire | 13/13 | Administration complète; certaines opérations sensibles restent réservées au propriétaire. |
| `manager` — Gestionnaire | 13/13 | Pilotage, équipe et gestion opérationnelle; certaines actions restent réservées au propriétaire. |
| `support` — Support | Vue d'ensemble, établissements, santé, support, équipe, SMS | Assistance, lecture des établissements, suivi des SMS et relance des messages. Pas de configuration du fournisseur SMS. |
| `finance` — Financier | Vue d'ensemble, établissements, support, abonnements, SMS, paiements | Suivi financier et lecture du Journal SMS; pas de relance ni de configuration SMS. |
| `marketing` — Marketeur | Vue d'ensemble, newsletter, site public | Campagnes et contenu public, avec restrictions de champ côté serveur. |
| `closer` — Closer | Vue d'ensemble, établissements | Prospection et suivi des essais. |

L'onglet **Équipe plateforme** affiche déjà les espaces accessibles pour chaque rôle d'agent. L'autorisation est aussi vérifiée côté serveur avec `requirePlatform`; masquer un bouton dans l'interface n'est pas la seule protection.

## Rôles au niveau d'un établissement

Le catalogue des équipes d'école/université comprend 14 rôles, distincts des six rôles de plateforme :

`direction`, `censeur`, `surveillant`, `secretaire`, `comptable`, `caissier`, `enseignant`, `bibliothecaire`, `cantinier`, `infirmier`, `logistique`, `accueil`, `doyen`, `examens`.

Chaque rôle reçoit les domaines déclarés dans `server/roles.js`; la direction seule a `*` et conserve la gestion des comptes. Le serveur contrôle aussi les appels API par domaine.

## Fonctionnalités Super Admin déjà présentes

- Vue d'ensemble : établissements, MRR, encaissements, essais à convertir et tickets ouverts.
- Établissements : recherche, états d'accès, gestion de l'abonnement, relance et ouverture contrôlée de l'espace client.
- Modules activables par établissement.
- Support, demandes d'accès, santé technique et journal d'audit.
- Équipe plateforme : matrice des rôles, recherche par nom/e-mail, filtres par rôle/statut, création, suspension/réactivation et retrait.
- Abonnements, paiements/pays, newsletter, Journal SMS et intégrations.
- Contenu du site public modifiable depuis l'administration.
- Les rôles d'école sont également filtrés côté serveur; le cycle d'audit couvre direction, personnel, enseignant et parent.

## Correctif fait pendant cette revue

Le Journal SMS avait une incohérence d'interface : l'API autorisait le support à relancer, mais le bouton de relance unitaire lui était caché; le bouton groupé pouvait apparaître au rôle finance alors que l'API lui répondait `403`. La séparation est maintenant explicite : `owner`, `manager` et `support` peuvent relancer; `finance` garde la lecture seule. La configuration reste réservée à `owner`/`manager`.

L'audit simulé couvre désormais aussi ces droits, la sandbox eSMS, la lecture seule de la route Congo-Brazzaville `+242`, la conservation de `+243` et la non-divulgation de la clé.

## Ajouts recommandés, par priorité

1. **Rendre la 2FA obligatoire pour les rôles sensibles** (`owner`, `manager`, puis `finance`/`support` selon la politique). La 2FA TOTP et les codes de secours existent déjà, mais leur activation est optionnelle.
2. **Politiques plus granulaires** : droits lecture/écriture par action, et périmètre d'établissement explicite. Aujourd'hui les rôles plateforme sont prédéfinis; il n'y a pas d'éditeur de rôles personnalisés.
3. **Prévisualisation des droits** : simuler l'écran vu par chaque rôle avant de lui attribuer le compte; la matrice actuelle informe, mais ne simule pas une session.
4. **Garde-fous de production** : distinguer clairement préproduction et production pour les réglages SMS/paiement, exiger une confirmation renforcée pour les changements sensibles et garder un audit vérifiable.

Ne pas déployer une clé dans Git ni partager des secrets dans le chat. Les vérifications locales n'envoient aucun SMS réel; une validation fournisseur exige une sandbox et un contrôle de route sans envoi.

## Validation réalisée

`npm run check` réussit : typecheck, traductions, liens, build, rendu des pages, audit d'API, contrôles métier, production, schéma et durabilité. L'audit fonctionnel indique **318/318**. Les tests eSMS et Brevo de validation utilisent des faux endpoints locaux; aucun appel fournisseur ni SMS réel n'a été réalisé. La validation Render réelle reste à faire après déploiement dans un environnement isolé.
