# Relais e-mail Google Apps Script

School Net Academy peut utiliser un petit relais Google Apps Script pour envoyer ses e-mails transactionnels depuis le compte Google de l'établissement. L'application continue de choisir les destinataires selon l'établissement et leur rôle (enseignant, direction, parent, etc.) et de journaliser les résultats dans sa file e-mail; Apps Script ne lit pas directement la base Supabase.

Le code prêt à coller se trouve dans [`apps-script/SchoolNetMailRelay.gs`](../apps-script/SchoolNetMailRelay.gs) et est aussi affiché dans les réglages e-mail de la plateforme.

## Ce que ce relais fait — et ne fait pas

- Reçoit une requête HTTPS du serveur School Net et envoie **un seul destinataire par requête**, avec texte, HTML et `Reply-To` facultatif.
- Utilise le service intégré `MailApp` et le compte qui exécute le déploiement. Le service vérifie le secret partagé, refuse les corps trop grands et renvoie l'erreur de quota de Google à la file de reprise.
- Ne contient pas de clé Supabase, de clé Gmail ou de secret dans le dépôt. Il ne lit pas lui-même les fiches des enseignants.
- N'envoie pas sans limite. La documentation Apps Script indique actuellement 100 destinataires par période de 24 h pour un compte consommateur (par exemple `gmail.com`) et 1 500 pour Google Workspace. Les quotas sont par utilisateur, peuvent changer et peuvent être soumis à des limites supplémentaires du produit Google. Un même message a une limite distincte de 50 destinataires; ce relais en accepte un seul.
- Est **sortant uniquement**. L’import Gmail entrant est une intégration distincte par Gmail API et OAuth en lecture seule; ses paramètres (boîte, portée, pièces jointes et rétention) et sa configuration sont décrits dans [`docs/RECEPTION_GMAIL.md`](RECEPTION_GMAIL.md).

Sources Google : [Quotas Apps Script](https://developers.google.com/apps-script/guides/services/quotas) et [Configurer le serveur MCP Gmail](https://developers.google.com/workspace/gmail/api/guides/configure-mcp-server?hl=fr).

## Installation

1. Connectez-vous à [Google Apps Script](https://script.google.com/) avec le compte Gmail qui doit apparaître comme expéditeur. Créez un projet et collez le contenu du fichier `apps-script/SchoolNetMailRelay.gs`.
2. Dans **Paramètres du projet → Propriétés du script**, ajoutez `SNA_RELAY_SECRET` avec un secret aléatoire long (au moins 32 caractères). Ne le mettez pas dans le code source. Gardez-le privé et ne donnez pas l'accès d'édition du projet aux utilisateurs non fiables.
3. Cliquez **Déployer → Nouveau déploiement → Application Web**. Choisissez **Exécuter en tant que : moi** et, pour que le serveur School Net puisse appeler le point de terminaison, **Qui a accès : tout le monde**. Le secret partagé protège les POST; le `GET` de sonde ne révèle pas le secret et n'envoie aucun e-mail.
4. Autorisez le script lors de son premier déploiement, puis copiez l'URL terminant par `/exec`.
5. Dans School Net Academy, ouvrez les réglages d'intégration e-mail, choisissez le relais Google Apps Script, collez l'URL et saisissez le même secret dans **Secret partagé**. Enregistrez.
6. Lancez d'abord **Envoyer un test** vers une adresse que vous contrôlez. Vérifiez le résultat dans l'interface, puis confirmez la réception et le dossier **Envoyés** du compte Google.

Le code renvoie une erreur explicite lorsque le quota Google est épuisé. Si un secours Brevo est activé dans la plateforme, il est utilisé uniquement pour cette erreur précise; sinon la file attend le renouvellement du quota avant une nouvelle tentative.

## API Gmail et API MCP

La page Google fournie décrit la configuration du **serveur MCP Gmail** : elle demande d'activer `gmail.googleapis.com` (API Gmail) et `gmailmcp.googleapis.com` (API Gmail MCP), puis de configurer OAuth pour l'application d'IA. Ces API ne sont pas requises par ce relais Apps Script, qui utilise `MailApp`; il n'est donc pas nécessaire d'activer un serveur MCP pour l'envoi depuis School Net. La réception décrite dans [`docs/RECEPTION_GMAIL.md`](RECEPTION_GMAIL.md) utilise, elle, Gmail API avec un flux OAuth propre à l’application. Le connecteur Gmail de la session ne transmet pas ses jetons au serveur School Net.

## Déploiement et portée

Le fichier Apps Script et son affichage dans l'administration sont versionnés ici; l’import Gmail est également implémenté, mais ni le déploiement Apps Script ni le client OAuth Google ne sont configurés par les tests locaux. Le propriétaire doit effectuer les étapes dans Apps Script et Google Cloud, puis connecter la boîte depuis la plateforme (voir [`docs/RECEPTION_GMAIL.md`](RECEPTION_GMAIL.md)). Aucun e-mail réel n'est envoyé et aucun compte Gmail n'est connecté par les tests de ce dépôt.
