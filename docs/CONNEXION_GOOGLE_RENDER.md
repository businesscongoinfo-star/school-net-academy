# Connexion Google sur Render

La création d'un **établissement** via Google associe le compte School Net au sujet Google vérifié. L'utilisateur remplit les informations de l'établissement, accepte les conditions et choisit aussi un mot de passe de secours. Les autres rôles (parents, personnel) restent créés et rattachés par leur établissement : ce parcours ne crée pas librement ces comptes.

## Configuration Google Cloud

1. Dans Google Cloud Console, sélectionner ou créer un projet et configurer l'écran de consentement OAuth (nom de l'application, coordonnées, domaine, liens vers confidentialité et conditions). Sélectionner l'audience appropriée. En mode « Test », ajouter les comptes de test autorisés ; une publication et une vérification Google peuvent être nécessaires pour l'accès public.
2. Créer un **ID client OAuth de type application Web**.
3. Ajouter comme origine JavaScript autorisée `https://school-net-academy.onrender.com` et comme URI de redirection autorisé **exactement** `https://school-net-academy.onrender.com/api/auth/oauth/google/callback`. Adapter ces deux adresses si le domaine public change.
4. Dans le service Render, rubrique **Environment**, définir `GOOGLE_CLIENT_ID` et `GOOGLE_CLIENT_SECRET` avec les valeurs fournies par Google. Ne pas les publier ni les communiquer dans le chat. Vérifier que `APP_URL` ou `RENDER_EXTERNAL_URL` correspond bien au domaine public. Conserver `SESSION_SECRET` stable et secret.
5. Enregistrer et redéployer sur Render. Tester avec un compte Google de test autorisé et une nouvelle adresse qui n'est pas déjà utilisée dans l'application ; compléter la création et vérifier la déconnexion/reconnexion. Aucun compte réel ne doit être créé sans accord.

## Sécurité et limites

- La connexion exige un e-mail vérifié par Google et utilise l'identifiant Google stable (`sub`), pas une association automatique par e-mail. Un compte School Net existant n'est **pas** lié automatiquement ; son utilisateur continue à se connecter avec son mot de passe. Le rattachement authentifié d'un compte existant n'est pas implémenté.
- Un mot de passe de secours est requis à l'inscription. Si la double authentification School Net est activée, utiliser le mot de passe et le code de sécurité : le parcours Google ne la contourne pas.
- L'inscription est limitée au navigateur ayant effectué l'autorisation, avec preuve signée temporaire. Si elle expire, recommencer avec Google. Les images sont décoratives et ne représentent pas nécessairement des établissements partenaires.
- Les tests automatisés utilisent un Google simulé ; ils ne valident pas la configuration Google réelle, le consentement public ni le déploiement Render.
