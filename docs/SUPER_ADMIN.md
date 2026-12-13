# La super administration, de A à Z

Espace réservé à l'équipe de la plateforme : `https://school-net-academy.onrender.com/plateforme`
(réservé aux comptes dont `platform_role` est défini). Il a sa propre coquille — pas de menu école —
avec navigation latérale sur ordinateur et tiroir plein écran sur téléphone.

## Rôles et périmètre

| Rôle | Ce qu'il voit |
| --- | --- |
| **Propriétaire** | Tout, y compris la configuration technique et la purge des données de test. Seul rôle impossible à suspendre ou supprimer. |
| **Gestionnaire** | Établissements, équipe, abonnements, newsletter, support, intégrations, site public. |
| **Support** | Établissements (lecture et assistance), santé technique, support, relances SMS. |
| **Financier** | Établissements, abonnements et facturation, journal SMS. |
| **Marketeur** | Vue d'ensemble, newsletter, site public. |
| **Closer** | Vue d'ensemble et établissements (conversion des essais). |

Les droits sont vérifiés **côté serveur** (`requirePlatform`), pas seulement dans l'interface : un
agent marketing qui appelle `/api/platform/tenants` reçoit un 403.

## Les espaces de travail

1. **Vue d'ensemble** — établissements, MRR, encaissements 30 jours, abonnés newsletter, file
   « à traiter aujourd'hui » (comptes bloqués, essais à convertir sous 48 h, tickets ouverts).
2. **Établissements** — recherche, fiche détaillée : prolonger un essai, activer manuellement,
   encaisser un abonnement, régénérer l'accès du propriétaire, ouvrir l'espace du client,
   envoyer une relance, changer l'offre, les sièges et les notes internes.
3. **Modules par école** — catalogue de 13 modules, activation/coupure par établissement avec
   traçabilité (`source = plan | ecole`) et retour au plan par défaut.
4. **Santé technique** — sondes de disponibilité, latence moyenne, routes lentes, budget de
   requêtes, état de la persistance.
5. **Support** — tickets (création, fil de discussion, priorité, clôture) et **demandes d'accès** :
   quand un utilisateur ne peut pas recevoir son e-mail de réinitialisation, la demande arrive ici
   avec trois issues : lien d'accès, mot de passe provisoire, ou clôture.
6. **Journal d'audit** — chaque action sensible, avec auteur, IP et valeurs avant/après.
7. **Équipe plateforme** — création d'agent avec mot de passe provisoire, changement de rôle,
   **suspension** (sessions fermées immédiatement, historique conservé) et retrait.
8. **Abonnements** — historique des factures et encaissements, total perçu.
9. **Newsletter** — campagnes (brouillon, envoi, statistiques) et base d'abonnés.
10. **Journal SMS** — messages envoyés, erreurs, relance unitaire ou par lot.
11. **Intégrations** — Supabase, e-mails (relais maison, SMTP, Resend), SMS, assistant IA,
    persistance, données de démonstration, et test de chaque canal.
12. **Site public** — textes de la page d'accueil (accroche, chiffres, tarifs, contact, bandeau),
    enregistrés sans redéploiement, avec retour aux valeurs d'origine.

## Cycle de vie d'un établissement

`essai` → (essai terminé) → `bloqué` (402) → `actif` après paiement → `suspendu` si impayé.

Quand l'accès est coupé, toutes les routes métier répondent `402 ABONNEMENT_REQUIS`. Le mur
d'abonnement de l'application redirige alors automatiquement vers `/app/abonnement` : l'école voit
son état, ses factures et les offres, et peut régler elle-même (Mobile Money, carte, virement,
espèces). L'écran de facturation reste accessible pendant le blocage — sinon l'école ne pourrait
jamais se réactiver.

## Sécurité et traçabilité

- **Sessions** : une suspension révoque immédiatement les cookies de l'agent ou du membre.
- **Impersonation** : jeton court, journalisé, il ouvre une session école sans connaître le mot de
  passe du client.
- **Audit** : `recordAudit` enregistre auteur, IP, valeurs avant/après pour chaque changement
  (modules, abonnements, équipe, contenu, support).
- **Données de test** : la purge ne vise que `tnt_demo`, `tnt_essai`, `tnt_expire` — jamais un vrai
  établissement.
- **Mots de passe** : provisoires, affichés une seule fois, jamais stockés en clair.

## Vérifications automatiques

`npm run check` couvre : liens internes (`scripts/check-links.mjs` — aucun menu, raccourci ou
notification ne pointe vers une page inexistante), rendu de toutes les pages, 279 vérifications
d'audit dont le cycle complet de la super administration (création d'établissement, suspension,
modules, abonnement, équipe, suspension d'agent, mur d'abonnement, site public, RBAC).

## Notifications et canaux

- **E-mails** : relais maison (Apps Script), Brevo, SMTP ou Resend — voir
  `docs/ACCES_PARENT_ET_EMAILS.md`. Diagnostic direct : `GET /api/health?relay=1`.
- **SMS gratuits** : le téléphone Android de l'école sert de passerelle (aucun
  abonnement) — voir `docs/SMS_GRATUIT.md`. API appareil : `/api/gateway/*`,
  authentifiée par le jeton d'appairage.
- **Paiements en ligne** : Monerails (Mobile Money + carte, 22 pays) — voir
  `docs/MONERAILS.md`. Webhook signé : `POST /api/webhooks/monerails`.
- **Familles prévenues** : chaque mouvement génère in-app + e-mail + SMS — voir
  `docs/NOTIFICATIONS_PARENTS.md`.
