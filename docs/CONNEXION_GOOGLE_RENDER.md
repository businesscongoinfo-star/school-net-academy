# Connexion Google sur Render

Le callback OAuth Google est conservé pour les comptes School Net dont l'identité Google (`sub`) est déjà liée dans `google_identities`. Il ne crée plus de comptes et n'associe pas de nouvelle identité. Pour ouvrir un nouvel établissement, utilisez le formulaire classique sur `/inscription`, avec une adresse e-mail, un mot de passe et la confirmation de l'adresse. Les comptes déjà liés restent compatibles avec la connexion Google.

## Configuration Google Cloud

1. Dans Google Cloud Console, sélectionner ou créer un projet et configurer l'écran de consentement OAuth (nom de l'application, coordonnées, domaine, liens vers confidentialité et conditions). Sélectionner l'audience appropriée. En mode « Test », ajouter les comptes de test autorisés ; une publication et une vérification Google peuvent être nécessaires pour l'accès public.
2. Créer un **ID client OAuth de type application Web**.
3. Ajouter comme origine JavaScript autorisée `https://school-net-academy.onrender.com` et comme URI de redirection autorisé **exactement** `https://school-net-academy.onrender.com/api/auth/oauth/google/callback`. Adapter ces deux adresses si le domaine public change.
4. Dans le service Render, rubrique **Environment**, définir `GOOGLE_CLIENT_ID` et `GOOGLE_CLIENT_SECRET` avec les valeurs fournies par Google. Ne pas les publier ni les communiquer dans le chat. Vérifier que `APP_URL` ou `RENDER_EXTERNAL_URL` correspond bien au domaine public. Conserver `SESSION_SECRET` stable et secret.
5. Après déploiement, tester la connexion avec un compte School Net dont l'identité Google est déjà liée. Une adresse Google inconnue ne peut pas créer de compte ; elle est dirigée vers l'inscription classique. Aucun compte réel ne doit être créé sans accord.

## Sécurité et limites

- La connexion exige un e-mail vérifié par Google et identifie le compte à l'aide du sujet Google stable (`sub`), jamais par correspondance d'adresse e-mail. Une identité Google inconnue ne peut ni créer un compte ni être rattachée automatiquement à un compte existant.
- L'inscription classique requiert son propre mot de passe et la confirmation de l'adresse e-mail. Si la double authentification School Net est activée, la connexion Google conserve l'étape TOTP et ne la contourne pas.
- Les tests automatisés utilisent un Google simulé ; ils ne valident pas la configuration Google réelle, le consentement public ni le déploiement Render.
