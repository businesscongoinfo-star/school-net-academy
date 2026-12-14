# Audit de sécurité — travaux en cours

Ce document suit les vérifications et les limites connues. Il ne constitue pas un audit de sécurité indépendant ni une autorisation de mise en production.

## Corrections et contrôles

- Les détails de la fiche élève renvoyés aux enseignants masquent aussi les champs SQL (`guardian_phone`, `guardian_email`, `birth_date`, etc.) et le solde financier agrégé de la liste. Un contrôle automatisé couvre ces champs et les paiements dans la fiche individuelle.
- Le parcours mot de passe et MFA limite les erreurs via la base ; un test avec deux instances et un service Supabase simulé couvre la limite de mot de passe. Les autres protections et tests figurent dans les scripts `check-production.mjs` et `check-durability.mjs`.
- Sur le projet Supabase relié, les fonctions `claim_lock` et `release_lock` existent et le rôle `service_role` dispose du droit SQL d'exécution. Ceci ne valide pas à lui seul l'accès REST depuis Render, le fonctionnement sous charge ou la récupération après une panne.

## Points à traiter avant validation globale

- Le journal familial filtre désormais les nouveaux e-mails et notifications par établissement et élève, ainsi que par destinataire actuel pour les e-mails. Les anciens messages non attribués ne sont pas affichés dans ce journal, mais restent conservés. La messagerie s'appuie sur le rattachement explicite de l'élève à son parent et à son école. Vérifier les autres parcours de notification et les migrations sur un instantané isolé avant déploiement.
- Poursuivre la revue des autorisations et du cloisonnement inter-établissements et inter-familles pour toutes les routes, y compris les accès directs par identifiant. Les tests automatisés existants ne constituent pas une preuve d'absence de faille.
- Tester la limitation MFA entre instances, les pannes du verrou et de la publication, puis la restauration d'une sauvegarde réelle dans un environnement isolé. Ne pas tester une restauration sur les données de production.
- Vérifier en environnement fournisseur de test les callbacks de paiement, leurs signatures, la devise et la couverture par pays, ainsi que l'attribution contractuelle des frais à l'établissement. Ne pas effectuer de transaction réelle sans accord spécifique.
- Vérifier la réception des communications et les parcours OAuth avec les comptes et configurations appropriés. L'inscription Google complète, les passkeys et les comptes individuels élèves ne sont pas implémentés ; Facebook reste désactivé.
- Avant déploiement, vérifier `SESSION_SECRET`, l'accès au verrou Supabase depuis le service Render, une sauvegarde récupérable et un plan de retour arrière. Les échecs d'accès au verrou bloquent volontairement la connexion.

## SasPay (non connecté)

SasPay est seulement recensé comme fournisseur en préparation : aucune clé ne peut être enregistrée et aucun encaissement ne peut être envoyé par cet adaptateur. La documentation officielle précise que le sandbox utilise un compte distinct et `https://sandbox-api.saspay.me/api/v1` ; le préfixe de clé ne suffit pas à garantir un test sans argent réel. Une intégration complète nécessite notamment pays et devises confirmés, idempotence, validation des webhooks, réconciliation, tests sandbox et vérification des frais à la charge de l’établissement. Source : https://docs.saspay.me/sandbox.
