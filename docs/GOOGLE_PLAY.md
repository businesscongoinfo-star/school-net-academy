# Préparer School Net Academy pour Google Play

## État de la préparation

Le dépôt possède déjà une PWA : manifeste installable, icônes PNG 192/512 et maskable, service worker et pages publiques `/conditions` et `/confidentialite`. Le chemin retenu pour cette préparation est une **Trusted Web Activity (TWA)** générée avec Bubblewrap : l’application Android ouvrira la PWA sur son domaine vérifié, sans ajouter une WebView ou recopier l’interface dans un projet natif.

Le contrôle local `npm run check:android` vérifie les éléments PWA présents dans le dépôt. Il ne contacte pas le site hébergé et ne remplace pas la vérification de publication.

**Aucun projet Android, AAB signé, compte Play Console ou déploiement Digital Asset Links n’est créé par cette préparation.** La génération finale doit attendre les décisions ci-dessous et un environnement avec JDK/Android SDK. Ces outils n’étaient pas disponibles lors de la préparation.

## Décisions à fixer avant l’initialisation

1. **Origine Android retenue :** `https://school-net-academy.onrender.com` (choix de l’utilisateur). Cette URL provient du guide Render, mais n’a pas été vérifiée en direct; le README mentionne aussi Vercel. Avant de générer l’application, confirmer que cette adresse est bien le site de production voulu et qu’elle sert `/manifest.webmanifest`, l’application et `/.well-known/assetlinks.json`. Si un domaine personnalisé est choisi, utiliser celui-ci partout à la place.
2. **Identifiant Android définitif non choisi.** Il doit être unique et décidé avant la première création de l’application Play Console; ne pas publier avec un identifiant d’exemple ou temporaire. Exemple de syntaxe uniquement : `cg.votreorganisation.schoolnet`.
3. **La clé de téléversement / signature et son stockage sécurisé.** La clé et ses mots de passe ne doivent jamais être commités ou envoyés dans le dépôt. Conserver une sauvegarde sûre; une clé perdue peut bloquer les mises à jour si la procédure de récupération n’est pas configurée.

## 1. Vérifier les éléments locaux

Depuis la racine du dépôt :

```bash
npm run check:android
```

Le contrôle vérifie le JSON du manifeste, l’inclusion de `start_url` dans `scope`, les dimensions réelles des icônes PNG, le lien vers le manifeste, l’enregistrement du service worker et l’existence de la route de confidentialité.

## 2. Vérifier le site de production

Sur un poste disposant de Node.js 22.5 ou plus (version déclarée par le dépôt), du JDK 17 et d’Android Studio ou des outils Android SDK, contrôler d’abord le domaine choisi :

```bash
npm run android:validate -- --url=https://school-net-academy.onrender.com
```

La commande Bubblewrap valide la PWA publiée selon ses critères TWA. Elle doit utiliser exactement l’origine qui sera associée à l’application Play. Cette étape doit être faite en ligne; une réussite du préflight local ne la remplace pas.

## 3. Générer le projet TWA Android

```bash
npm run android:init -- --manifest=https://school-net-academy.onrender.com/manifest.webmanifest --directory=android
```

Bubblewrap pose des questions interactives. Vérifier soigneusement les valeurs préremplies et saisir l’identifiant Android définitif. En particulier :

- le domaine doit être l’origine de production retenue;
- le chemin de démarrage doit rester celui du manifeste (`/app?source=pwa`);
- le nom affiché et le nom court doivent être adaptés au lanceur Android;
- choisir un chemin de clé ignoré par Git; le fichier par défaut Bubblewrap est `android/android-keystore` et est ignoré par `.gitignore`;
- ne pas activer notifications, facturation Play ou délégation de localisation si l’application n’en a pas réellement besoin.

Après génération, vérifier `android/twa-manifest.json`. Bubblewrap peut y enregistrer un chemin absolu vers la clé; avant de suivre ce fichier par Git, rendre `signingKey.path` portable (par exemple `./android-keystore`, depuis le dossier Android) et garder la clé à cet emplacement ignoré. Le script `android:build` compile depuis `android/`. Le projet Android et sa configuration source peuvent être suivis par Git; les clés, fichiers de mots de passe, `local.properties`, sorties Gradle, APK et AAB ne le doivent pas.

## 4. Construire le bundle Android

Quand JDK 17 et Android SDK sont configurés :

```bash
npm run android:build
```

Bubblewrap peut demander l’installation de composants Android et l’acceptation de leurs licences. Le bundle de publication généré par Bubblewrap est `android/app-release-bundle.aab`. La compilation, la signature, l’installation sur un appareil Android et le lancement réel doivent être vérifiés avant téléversement. Vérifier aussi dans Play Console l’exigence de niveau API cible en vigueur au moment de la publication; elle peut évoluer.

Activer Play App Signing dans Play Console et utiliser la clé d’upload selon le parcours proposé. Ne jamais remplacer la clé entre versions sans suivre la procédure Google prévue.

## 5. Associer l’application Android au site

Une TWA ne s’affiche en plein écran que si le site prouve qu’il autorise le package Android. Après avoir fixé le package et obtenu l’empreinte SHA-256 du **certificat de signature d’application Play** dans Play Console, remplacer les deux valeurs d’exemple ci-dessous par les valeurs réelles, puis générer le fichier :

```bash
ANDROID_PACKAGE_ID='IDENTIFIANT.ANDROID.DEFINITIF' \
ANDROID_SHA256_CERT_FINGERPRINTS='EMPREINTE_SHA256_DU_CERTIFICAT_PLAY' \
node scripts/generate-assetlinks.mjs
```

Par défaut, cette commande affiche le JSON sans rien écrire. Après avoir vérifié le package et chaque empreinte, ajouter `--write` pour produire `web/public/.well-known/assetlinks.json`. Plusieurs empreintes peuvent être séparées par des virgules; le script conserve les relations d’autres packages déjà présentes et remplace seulement l’entrée du package fourni.

Utiliser l’empreinte du certificat d’application indiqué par Play App Signing, pas seulement celle de la clé d’upload. Ajouter une empreinte locale/de test uniquement si cette version doit aussi être reconnue. Ne pas publier de fichier vide ou contenant des valeurs d’exemple. Déployer le fichier sur **le même domaine** que la TWA et vérifier ensuite qu’il est servi publiquement à `https://school-net-academy.onrender.com/.well-known/assetlinks.json` en JSON, sans redirection vers la page d’accueil.

## 6. Préparer la fiche Play et la revue

Avant de soumettre le bundle, réunir et vérifier dans Play Console :

- nom, descriptions, catégorie, coordonnées de support et pays de diffusion;
- icône de fiche 512×512 (une icône existe dans `web/public/icon-512.png`, à valider pour la fiche), captures d’écran Android et visuel promotionnel requis par la console (ces éléments de fiche n’ont pas été créés ici);
- URL publique de la politique de confidentialité (`https://school-net-academy.onrender.com/confidentialite`) et exactitude de son contenu au regard de l’hébergement et des fournisseurs effectivement utilisés;
- déclarations exactes de sécurité des données, collecte/partage, public cible, classification du contenu et permissions;
- instructions d’accès pour la revue. Comme la plateforme est protégée par connexion et contient des données scolaires, fournir un compte de démonstration isolé et des données fictives si la console le demande; ne jamais donner un compte d’école ou un dossier réel d’élève;
- examen des règles Play applicables aux abonnements et paiements web déjà proposés par la plateforme, ainsi qu’aux fonctions destinées aux écoles, parents et mineurs;
- tests du parcours de connexion, déconnexion, liens externes, navigation hors-ligne, retour réseau et comportement sur plusieurs tailles d’écran Android.

Les formulaires et seuils de publication de Google Play peuvent évoluer. Les renseigner selon le comportement réel de l’application, pas selon les résultats du seul test local.

## Ce qui reste à faire pour pouvoir soumettre

- [ ] Confirmer l’origine de production finale et vérifier en direct manifeste, HTTPS et application.
- [ ] Choisir l’identifiant Android définitif et créer l’application dans Play Console.
- [ ] Installer JDK 17 / Android SDK, générer puis tester le projet Bubblewrap.
- [ ] Activer Play App Signing, obtenir le bon certificat et déployer `assetlinks.json`.
- [ ] Finaliser la fiche, les déclarations, le compte de revue et les visuels Play.
- [ ] Construire et téléverser l’AAB, puis terminer les tests/revues exigés par Play Console.

**Cette documentation prépare une soumission; elle ne signifie pas que l’application a été publiée ni que Render, Vercel, les Digital Asset Links ou Google Play ont été validés en direct.**
