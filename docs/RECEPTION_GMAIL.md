# Réception des e-mails de la plateforme par Gmail

Cette intégration importe les nouveaux messages de la boîte de réception **`businesscongo.info@gmail.com`** dans School Net Academy. Elle est indépendante du relais Apps Script d’envoi sortant.

## Portée et confidentialité

- OAuth Google utilise uniquement le scope `gmail.readonly` : l’application ne peut ni envoyer, ni supprimer, ni modifier les messages dans Gmail.
- La recherche porte sur les nouveaux messages `INBOX`, en excluant les messages `SENT`. La connexion est limitée à l’adresse exacte `businesscongo.info@gmail.com`; une autre boîte est refusée.
- L’application conserve les en-têtes Gmail et le texte seulement. Elle n’appelle jamais l’API des pièces jointes, ignore les parties MIME signalées comme pièces jointes et transforme le HTML en texte brut quand aucun texte brut n’existe. Le HTML brut et les fichiers ne sont pas stockés. Pour borner le stockage, le corps est limité à 200 000 caractères et les en-têtes à 200 champs / 48 Ko; l’interface signale un corps tronqué.
- La synchronisation passe toutes les cinq minutes, une page de 50 messages au plus par exécution. Les identifiants Gmail sont dédupliqués; les gros volumes sont repris par pages au passage suivant.
- Chaque message expire 90 jours après sa date de réception. Le cron purge les messages expirés; la même purge tourne sur le serveur Node persistant.
- Les routes d’état, de synchronisation et de lecture exigent le rôle **propriétaire de la plateforme**. Aucun autre rôle (y compris manager, support, enseignants et directions d’école) ne peut lire le contenu.
- Les messages sont conservés dans la table SQLite locale `gmail_inbox_messages`, puis sauvegardés avec l’instantané existant dans Supabase (`app_state`). Ce dépôt ne crée pas de table Gmail SQL directe dans le projet Supabase.
- Le jeton de renouvellement OAuth est chiffré AES-256-GCM avant d’entrer dans l’instantané. Configurez une clé stable `GMAIL_TOKEN_ENCRYPTION_KEY` (32 caractères aléatoires au minimum; une clé dédiée générée avec `openssl rand -base64 32` convient). En son absence, le chiffrement dérive une clé de `SESSION_SECRET`; si cette clé change, reconnectez Gmail.
- Aucun contenu de courriel n’est inscrit dans les journaux. La liste du propriétaire affiche 25 messages à la fois et permet de parcourir les pages précédentes.

## Configuration Google OAuth (à effectuer sur l’hébergement)

Aucun jeton fourni par l’extension Gmail/MCP connectée à Arena n’est transmis au serveur School Net Academy. La connexion ci-dessous crée une autorisation OAuth propre à l’application.

1. Dans un projet Google Cloud, activez **Gmail API** et configurez l’écran de consentement OAuth. Ajoutez `businesscongo.info@gmail.com` comme utilisateur de test si l’application est en mode test. Google peut demander la vérification de l’application pour le scope Gmail choisi avant une utilisation publique.
2. Créez un identifiant OAuth de type **Application Web** et ajoutez l’URI de redirection exacte affichée dans **Plateforme → Intégrations → Boîte de réception Gmail** :

   ```text
   https://<APP_URL>/api/platform/gmail-inbox/oauth/callback
   ```

   `APP_URL` doit être l’origine HTTPS canonique de cette application, identique sur l’API utilisée par la plateforme.
3. Définissez les variables d’environnement du serveur (Vercel et/ou Render, selon l’hébergement utilisé) :

   ```text
   GMAIL_OAUTH_CLIENT_ID=<identifiant OAuth Web>
   GMAIL_OAUTH_CLIENT_SECRET=<secret OAuth Web>
   GMAIL_TOKEN_ENCRYPTION_KEY=<secret aléatoire stable d’au moins 32 caractères>
   ```

   Conservez `SESSION_SECRET`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SNAPSHOT_ID` et `CRON_SECRET` configurés selon la procédure de déploiement existante. N’inscrivez aucun de ces secrets dans Git ou dans le navigateur.
4. Si plusieurs instances Node/Vercel publient le même instantané Supabase, appliquez la migration de bail d’écriture existante `supabase/migrations/20261211000001_app_write_lease.sql` au projet Supabase.
5. Redéployez l’application, ouvrez **Plateforme → Intégrations** avec le compte propriétaire, puis cliquez **Connecter la boîte Gmail** et sélectionnez le compte exact. Après le retour OAuth, le statut et l’heure de la dernière synchronisation s’affichent ici.

## Synchronisation et limites

Vercel appelle `/api/cron/gmail-inbox` toutes les cinq minutes avec `Authorization: Bearer $CRON_SECRET`; le serveur Node persistant utilise également un worker cinq minutes. Le verrou de persistance partagé et l’ID Gmail unique évitent les pertes et les doublons lorsque les deux voies fonctionnent sur le même instantané. Si le cron Vercel ou un worker n’est pas déployé, l’autre voie peut assurer la synchronisation.

Les appels Gmail API sont bornés par page et par exécution; les pages restantes sont reprises automatiquement. Les quotas et conditions Google s’appliquent : cette intégration n’est pas illimitée. En cas de quota temporaire, d’expiration ou de révocation OAuth, l’erreur non sensible apparaît dans l’interface propriétaire et la synchronisation reprend au prochain passage; une autorisation révoquée demande de reconnecter la boîte.

La déconnexion révoque le jeton Google au mieux et supprime immédiatement le jeton chiffré local. Elle ne supprime pas les messages déjà importés : ceux-ci restent accessibles au propriétaire jusqu’à leur expiration à 90 jours.

## Validation locale

```bash
npm run check:gmail-inbox
```

Le contrôle utilise une base temporaire et des réponses Google simulées. Il vérifie le callback OAuth, l’adresse de boîte autorisée, l’accès propriétaire uniquement, les en-têtes et le texte, l’absence de pièces jointes, la reprise par pages, la déduplication et la purge de rétention. Il n’appelle pas Google, ne se connecte à aucun vrai compte et n’envoie aucun e-mail.

Le déploiement OAuth, l’autorisation de `businesscongo.info@gmail.com` et la validation de réception en production restent à faire sur l’hébergement réel; ce dépôt ne contient pas les identifiants OAuth du serveur.
