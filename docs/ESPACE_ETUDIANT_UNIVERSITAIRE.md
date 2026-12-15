# Espace étudiant universitaire — intégration locale, activation conditionnelle

## État

Le portail et les API sont intégrés dans le code local. **Aucun déploiement ni
activation en production n'a été effectué ou demandé.** Le parcours n'est
activé qu'avec un drapeau explicite. En développement, `STUDENT_PORTAL_PILOT=1`
l'autorise pour les tests. En production, il faut `STUDENT_PORTAL_ENABLED=1`,
Render et une persistance Supabase configurée (`SUPABASE_URL` et
`SUPABASE_SERVICE_ROLE_KEY`) ; Vercel reste refusé. Ne configurez pas ces
variables de production avant validation et décision séparées.

Le rôle étudiant et ses tables ne sont migrés/créés au démarrage que lorsque
ce contrôle est actif. `studentRoleMigration.js` reste testé, mais une copie
représentative de la base de production et la procédure de restauration/retour
arrière doivent encore être validées avant toute activation réelle.

## Fonctionnalités intégrées

- La fiche universitaire peut conserver l'e-mail personnel de l'étudiant ;
  l'import CSV reconnaît les en-têtes français/anglais et l'export inclut la
  colonne. Les API masquent cette donnée aux comptes non-administrateurs.
- Une invitation de 72 heures crée un compte nominatif, rattaché à une fiche et
  à un établissement. Le jeton est aléatoire, stocké uniquement sous forme de
  hash, vérifié contre l'adresse de la fiche à chaque étape et consommé dans la
  transaction d'activation. Un nouveau lien révoque le précédent ; collisions,
  suspension et changement d'adresse empêchent l'activation.
- L'e-mail d'invitation passe par la messagerie configurée. Son journal ne
  conserve pas le HTML ni le texte contenant le jeton. En cas d'échec, la
  direction peut créer un nouveau lien depuis la fiche et le transmettre en
  privé. La page d'activation est marquée `no-store` et `no-referrer`.
- Le portail retourne les cours et leçons publiés correspondant au niveau, les
  annonces publiées aux étudiants, l'emploi du temps pertinent du jour et les
  documents personnels du seul étudiant connecté. Le contenu externe est limité
  aux liens HTTPS.
- Les documents (PDF/JPEG/PNG/WebP, 2 Mo maximum par fichier, 100 par étudiant)
  sont isolés par étudiant et établissement ; la direction peut les consulter,
  ajouter ou retirer depuis la fiche. Les messages étudiants utilisent des fils
  distincts des conversations parentales et ne sont visibles que par leur
  titulaire et le personnel de leur établissement.
- Les API de l'ancien espace scolaire sont refusées au rôle étudiant par défaut.
  Le parcours parent existant reste distinct.

## Vérifications locales

Les scripts dédiés couvrent la migration du rôle, les invitations, le portail,
les documents, les rôles et périmètres, le parcours HTTP complet, le drapeau
d'activation et le CSV. À relancer après toute modification :

```sh
node scripts/check-student-migration.mjs
node scripts/check-student-invitations.mjs
node scripts/check-student-portal.mjs
node scripts/check-student-scope.mjs
node scripts/check-student-flag.mjs
node scripts/check-student-csv.mjs
node scripts/check-student-flow.mjs
npm run typecheck
npm run build
```

## Avant toute activation réelle

1. Tester migration, restauration, synchronisation Supabase et retour arrière
   sur une copie représentative de production, y compris sessions, contraintes,
   index, déclencheurs et clés étrangères.
2. Vérifier la configuration et la délivrabilité du fournisseur d'e-mail,
   expiration, réémission et révocation avec la direction de l'établissement.
3. Compléter la revue des accès directs à chaque API, des rôles, des changements
   de rattachement et des données personnelles ; tester sauvegarde, restauration
   et suspension en conditions représentatives.
4. Vérifier les parcours de récupération, accessibilité, navigation mobile et
   traduction avant d'ouvrir l'espace aux étudiants.

Les informations personnelles et les documents étudiants ne doivent pas être
transmis automatiquement à un fournisseur d'IA.
