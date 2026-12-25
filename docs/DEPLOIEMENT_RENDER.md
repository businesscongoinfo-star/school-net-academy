# Déploiement Render — gratuit, sans quota de déploiement

Render héberge l'application telle quelle (serveur Node + SQLite + interface
compilée), sans la limite de 100 déploiements par jour de Vercel. C'est
l'alternative recommandée quand Vercel bloque.

## Ce qui est déjà prêt dans le dépôt

`render.yaml` décrit le service : `npm ci && npm run build`, puis `npm start`
(le serveur sert l'API **et** l'interface sur le même port), avec
`/api/health` comme sonde de santé.

## Mise en ligne, en 4 étapes

1. **Créer le service** — sur [render.com](https://render.com), connectez le
   dépôt GitHub `businesscongoinfo-star/school-net-academy`, puis
   **New → Blueprint** : Render lit `render.yaml` et propose le service
   `school-net-academy` (plan *Free*).
2. **Vérifier les variables d'environnement** (Render demande les entrées
   `sync: false` à la création) :

   | Variable | Valeur |
   | --- | --- |
   | `SUPERADMIN_EMAIL` | votre adresse (super administration) |
   | `SUPERADMIN_PASSWORD` | un mot de passe fort, choisi par vous |
   | `APP_URL` | `https://www.schoolnetacademy.com` (domaine public, retours Checkout et webhook Monerails) |
   | `SUPABASE_URL` | `https://sskqhiyebnlvdntmmhjb.supabase.co` (même projet que Vercel) |
   | `SUPABASE_SERVICE_ROLE_KEY` | la clé « service_role » du projet Supabase (Vercel → Settings → Environment Variables) |

   `SESSION_SECRET` est généré automatiquement par Render, et `SESSION_MODE=stateless`
   rend les sessions indépendantes de la base : un redémarrage ne déconnecte personne.
3. **Déployer** — Render construit et démarre (~3 min). Le domaine canonique
   demandé est `https://www.schoolnetacademy.com`. Vérifiez dans **Settings →
   Custom Domains** qu'il est bien associé à ce service et que Render confirme
   le DNS/HTTPS : `APP_URL` ne crée pas à lui seul cette association.
   Une fois le domaine actif, déclarez dans Monerails le webhook
   `https://www.schoolnetacademy.com/api/webhooks/monerails` (événements
   `checkout.session.*`). Le Blueprint fixe `APP_URL` sur ce domaine afin que
   les retours Checkout et l'écran **Intégrations → Paiements** utilisent la
   même adresse.
4. **Retrouver vos données** — avec `SNAPSHOT_ID=main` (valeur par défaut du
   blueprint), le service restaure l'instantané Supabase existant : l'école, ses
   élèves, ses classes, ses paiements et ses comptes sont là dès le premier
   démarrage. Les variables `SUPERADMIN_*` ne servent qu'en l'absence
   d'instantané ; elles peuvent être laissées telles quelles.

## Secours e-mail si le quota Google Apps Script est atteint

Le relais Google reste prioritaire. Pour éviter l'arrêt des notifications quand
Apps Script renvoie `Service invoked too many times for one day: email`, un
secours Brevo peut être activé explicitement dans **Plateforme → Intégrations →
E-mail** : sélectionnez le relais maison, choisissez **Brevo — secours**,
confirmez l'expéditeur dans Brevo → **Expéditeurs**, puis collez la clé API v3.
L'adresse utilisée par le secours doit correspondre exactement à l'expéditeur
confirmé; un domaine personnalisé n'est pas obligatoire. Le secours passe par
l'API HTTPS et n'exige donc pas l'ouverture des ports SMTP.

La bascule ne s'active que pour l'erreur exacte de quota quotidien — pas pour
une panne réseau ou une autre erreur du relais. Une fois activée, elle couvre
aussi les codes/liens de sécurité; le corps contenant le code ou le lien n'est
pas conservé dans la base ni dans la file locale, mais il est transmis à Brevo
pour livraison lors de la bascule. N'activez cette option que si ce traitement
est accepté. Lors de l'enregistrement, les
e-mails ordinaires en échec pour quota peuvent être repris sans attendre la
fenêtre de 24 h. Le statut de livraison indique le fournisseur qui a accepté le
message; une acceptation ne garantit pas sa réception.

La clé API saisie dans l'interface est enregistrée côté serveur et masquée dans
les réglages renvoyés au navigateur. En configuration par variables Render, les
noms équivalents sont `MAIL_QUOTA_FALLBACK_PROVIDER=brevo`, `BREVO_API_KEY` et
`MAIL_QUOTA_FALLBACK_FROM` (optionnel, adresse confirmée; sinon `MAIL_FROM` ou
l'adresse configurée est réutilisée). Sans clé valide, expéditeur confirmé et
compte Brevo autorisé à envoyer, le secours ne peut pas livrer; aucun test de
production n'est effectué automatiquement.

## Tâche planifiée des absences

**Pointage automatique sur Render (plan gratuit).** Le service gratuit s’endort après 15 minutes sans trafic, et la minuterie interne ne tourne plus pendant ce temps : les absences ne seraient pas pointées après l’heure de cours. Le workflow GitHub `.github/workflows/attendance-cron.yml` appelle donc `/api/cron/attendance` toutes les 5 minutes (il réveille aussi le service). Configurez le même secret dans les deux endroits : `ATTENDANCE_CRON_SECRET` dans Render (variables du service) et dans GitHub (Settings > Secrets and variables > Actions). Un passage en plan payant supprime la mise en veille mais ce workflow reste utile comme second déclencheur.

**Autres tâches automatiques.** Le workflow `.github/workflows/background-tasks.yml` appelle les mêmes routes `/api/cron/*` aux horaires de `vercel.json` : e-mails en file et import Gmail (toutes les 5 minutes), actualités (06 h et 17 h UTC), relances (06 h UTC), sauvegardes (01 h 35 UTC), rappels d’échéance d’abonnement à 15, 10 et 5 jours (07 h 20 UTC, route `/api/cron/subscription-reminders`) et bilans hebdomadaires (lundi 07 h 10 UTC).

**Échéance d’abonnement.** À l’échéance, l’équipe et la direction sont bloquées (réponse 402 et redirection vers Abonnement) ; les familles gardent leur espace. Un rappel est envoyé à la direction 15, 10 et 5 jours avant l’échéance ; une bannière s’affiche aussi à l’équipe dans les 15 derniers jours. Il utilise le même secret `ATTENDANCE_CRON_SECRET`. Lancement manuel possible : **Actions → Tâches automatiques → Run workflow**.

Le serveur Node démarre le même job automatique toutes les 60 secondes, mais il ne marque rien tant que la direction n’a pas activé la règle dans **Présences**. Le cron Vercel déclenche aussi `/api/cron/attendance` chaque minute (le plan Vercel doit autoriser cette fréquence; sinon, utilisez le planificateur Node/Render) : configurez `CRON_SECRET` (ou `ATTENDANCE_CRON_SECRET`) dans Vercel pour autoriser son en-tête Bearer. Si Render et Vercel doivent agir sur les mêmes dossiers, vérifiez qu’ils partagent le même projet Supabase et le même `SNAPSHOT_ID`, et que la migration `app_locks` / `claim_lock` est appliquée. Le bail partagé sérialise les exécutions et les marqueurs évitent les absences en double. Des instantanés distincts sont des environnements indépendants; ils ne se synchronisent pas.

## Newsletter d’actualités éducatives

Le worker Node vérifie les créneaux chaque minute et publie à **07 h et 18 h,
heure `Africa/Brazzaville`**. `vercel.json` ajoute une relance de secours de
06:00 à 06:09 UTC et de 17:00 à 17:09 UTC (UTC+1 à Brazzaville), via
`GET /api/cron/education-news`. Pour l’activer, déployez aussi sur Vercel,
configurez `CRON_SECRET` dans Vercel et gardez le même projet Supabase,
`SNAPSHOT_ID` et la fonction de verrou `app_locks/claim_lock` sur les deux
instances. Le verrou et la clé date/édition empêchent un double envoi. Sur
Render Free, gardez le service éveillé (par exemple avec le moniteur d’uptime
mentionné ci-dessous) si Vercel n’est pas déployé.

Aucun endpoint de ministère n’est prérempli : **aucune URL RSS/API officielle
n’a été validée pour les 54 pays**. La veille reste inactive pour un pays tant
qu’un responsable plateforme n’a pas ajouté et confirmé son flux RSS/API officiel
dans **Plateforme → Newsletter → Veille éducative**. L’ajout vérifie qu’il
s’agit d’un flux RSS/Atom ou d’une API JSON publique, HTTPS, sans redirection,
et contenant des liens d’articles sur le domaine du flux. Le responsable doit
confirmer l’origine ministérielle; cette confirmation n’est pas une validation
éditoriale de chaque édition. Les actualités centrales et ouest-africaines sont
prioritaires, sans exclure les autres régions. Les créneaux sans actualité
récente vérifiée ne produisent pas de newsletter.

L’édition publique est publiée même si le fournisseur e-mail est temporairement
indisponible; l’e-mail reste alors dans la file d’attente. Configurez aussi une
clé IA éditoriale (`OPENAI_API_KEY` ou **Intégrations → IA**) et un fournisseur
e-mail (`MAIL_PROVIDER`/configuration **Intégrations → E-mail**) pour une
édition immédiate.

**Tester l’édition** (Plateforme → Newsletter → Veille éducative) rédige une
édition avec les flux confirmés et l’IA configurée, puis envoie **un seul
message** à l’adresse saisie. Il ne crée aucune campagne ni publication,
n’envoie à aucun abonné et ne marque aucune actualité comme utilisée. C’est un
envoi réel : utilisez une adresse interne, et seulement après validation
explicite du responsable.

## Où vivent les données

| Plan | Disque | Persistance des données |
| --- | --- | --- |
| **Free** | éphémère (`/tmp`) | instantané Supabase (`SNAPSHOT_ID=main`, celui de l'école) — sûr depuis le correctif « ne plus perdre les données » |
| Starter ou plus | disque persistant | fichier SQLite sur disque : aucune dépendance à Supabase |

Le plan gratuit utilise donc `DB_FILE=/tmp/school-net.db` + Supabase, comme
Vercel. Le blueprint pointe volontairement sur l'instantané `main` : c'est
celui qui contient l'établissement. Deux instances qui partageraient le même
instantané ne peuvent pas se marcher dessus (bail d'écriture + refus de publier
un état plus ancien, voir `server/persist.js`) ; pour un environnement de test,
préférez un identifiant distinct, par exemple `SNAPSHOT_ID=render`.

Render expose aussi `RENDER_EXTERNAL_URL`, mais le Blueprint définit explicitement
`APP_URL=https://www.schoolnetacademy.com` : cette valeur prend priorité pour les
liens e-mail, les retours Checkout et l'adresse de webhook affichée dans
**Intégrations → Paiements**. Le serveur n'utilise `RENDER_EXTERNAL_URL` que si
`APP_URL` n'est pas configuré (`server/env.js`).

Pour passer au disque persistant (7 $/mois, hors offre gratuite) : décommentez
le bloc `disk` de `render.yaml`, passez `DB_FILE` à
`/var/data/school-net.db` et supprimez `SUPABASE_*` — la base devient un simple
fichier sur disque.

## Bon à savoir sur le plan gratuit

- Le service **s'endort après 15 minutes** sans visite : la première requête
  suivante prend 30 à 60 s (écran de chargement normal). Un moniteur gratuit
  (UptimeRobot, 5 min) suffit à le garder éveillé.
- Les redémarrages et redéploiements conservent les données grâce à
  l'instantané Supabase.
- HTTPS et nom de domaine `*.onrender.com` sont inclus ; un domaine personnel
  s'ajoute dans **Settings → Custom Domains**.

## Vérifier après la mise en ligne

Une fois le domaine associé au service et le certificat HTTPS actif :

```bash
curl https://www.schoolnetacademy.com/api/health
```

- `"persistence": "supabase"` et `"snapshot": {"version": …, "error": null}`
- `"boot": {"steps": {"seed": …}}` : **aucune** mention de démonstration
- Puis : inscription d'un établissement, déconnexion, connexion → le compte
  doit être retrouvé (c'est précisément ce qui échouait avant le correctif).

## Assistant pédagogique OpenAI

L'espace familial et l'espace de l'enseignant proposent un tuteur pédagogique séparé de l'aide publique locale. L'accès exige un établissement actif avec une offre et une date `paid_until` future : un essai ou un statut actif sans échéance ne suffit pas.
Le propriétaire peut configurer l'intégration OpenAI existante dans l'espace
plateforme ou définir `OPENAI_API_KEY` comme variable secrète dans Render
(Environment). `OPENAI_MODEL` est facultatif ; le modèle par défaut est
`gpt-4o-mini`. Une clé enregistrée dans les réglages plateforme est prioritaire
sur celle de l'environnement. Ne placez jamais de clé dans le dépôt ou dans
le navigateur. Le test d'intégration plateforme permet de vérifier réellement
la clé, le modèle et le quota ; une clé présente ne prouve pas que l'API répond.

La question saisie est transmise à OpenAI après accord explicite dans le
formulaire, sans transmission automatique du dossier élève ni de l'historique
des échanges. Les utilisateurs sont invités à ne pas saisir de données
personnelles. Les réponses peuvent être erronées et ne remplacent pas une
correction de l'enseignant. Si la clé manque ou si OpenAI échoue, aucune
réponse pédagogique locale n'est inventée : l'indisponibilité est indiquée.
L'utilisation de l'API est soumise aux tarifs et aux conditions du fournisseur ;
examiner au préalable les exigences de confidentialité et de protection des
mineurs applicables à l'établissement. La limite locale de 12 questions par
15 minutes et par compte est un garde-fou par processus, non une limite
partagée entre plusieurs instances ou persistante après redémarrage ; prévoir
une limitation centralisée et un budget fournisseur avant un déploiement à
plusieurs instances ou à grande échelle.

### Photos et messages vocaux du tuteur

Le tuteur peut dicter une question, enregistrer un message vocal (60 secondes
maximum) et joindre une photo après consentement explicite. Si la dictée du
navigateur échoue, l'interface bascule vers l'enregistrement et la transcription
OpenAI (`whisper-1`). Les boutons « Écouter les consignes » et « Écouter la
réponse » utilisent la synthèse vocale disponible dans le navigateur ; aucune
requête de synthèse n'est envoyée par l'application. Une seule image est envoyée
par question : les photos de moins de 20 Mo sont redimensionnées et compressées
en JPEG dans le navigateur (maximum 1,9 Mo), puis transmises en haute définition
à un modèle compatible vision pour mieux lire les énoncés. Les fichiers image
et audio ne sont pas conservés dans l'historique ; le texte du message et, le
cas échéant, sa transcription vocale, y sont enregistrés après l'envoi. Les
données jointes sont transmises à OpenAI selon le consentement et traitées
conformément aux conditions et réglages du fournisseur. Ne pas envoyer de
visage, de nom, de coordonnées, de notes ou de document confidentiel. Des coûts
d'API image et de transcription peuvent s'ajouter. Le microphone requiert HTTPS
et l'autorisation explicite du
navigateur ; certains appareils ou navigateurs peuvent ne pas prendre en charge
l'enregistrement ou la lecture vocale. Le test automatique utilise un fournisseur
simulé et ne prouve pas le bon fonctionnement réel du compte OpenAI.

## Témoignages des utilisateurs

Le formulaire public (accueil, section « Témoignages ») enregistre chaque
témoignage **en attente** : il n’apparaît jamais sur le site avant validation.
La relecture se fait dans **Plateforme → Newsletter → Témoignages des
utilisateurs** (rôles responsable et marketing). Chaque témoignage affiche
des indicateurs automatiques (lien, adresse e-mail, numéro de téléphone,
majuscules, répétitions) : ils aident la relecture sans rien bloquer.

Seuls les témoignages approuvés sont publics, sans adresse e-mail ni
statut interne. Un témoignage publié peut être retiré puis republié ; chaque
décision est inscrite dans le journal d’audit. Le formulaire est limité à
5 envois par heure et par connexion ; les adresses IP ne sont pas stockées
en clair. Le texte n’est jamais modifié par l’équipe : on approuve ou on refuse.

## Démonstrations, sauvegardes quotidiennes et bilans

- **Démonstration par établissement** : la page `/demo` crée un établissement isolé, avec des données d’exemple, ouvert 14 jours, sans e-mail réel ni paiement. Trois créations par heure et par connexion. La super-administration voit ces espaces dans l’onglet Établissements et peut les valider. Le jeu global `tnt_demo` n’est pas modifié.
- **Sauvegarde quotidienne** : chaque jour, la direction de chaque établissement (administrateurs actifs) reçoit une archive complète en pièce jointe. Aucune copie n’est conservée sur le serveur ; le journal (`tenant_backup_deliveries`) ne garde que le statut, le condensat et la taille. **Désactivée par défaut** : définir `BACKUP_EMAIL_ENABLED=1` sur Render, et un fournisseur acceptant les pièces jointes (Resend, Brevo ou SMTP). Le relais Apps Script ne transporte pas de pièce jointe ; sans fournisseur, le statut est « sans transport ».
- **Bilan hebdomadaire** : un bilan par semaine (élèves, présences, paiements), consultable par la direction dans Paramètres › Données. Aucun e-mail n’est envoyé.
- **Réintégration** : la super-administration peut réintégrer un établissement supprimé depuis son archive (nom exact et motif obligatoires). Les comptes reviennent sans mot de passe : la direction reçoit ensuite un lien d’accès sécurisé.
- **Tâches Vercel** : `/api/cron/backups` (chaque jour à 01 h 30 UTC) et `/api/cron/weekly-reports` (chaque lundi à 07 h UTC), protégées par `CRON_SECRET`, comme les autres tâches.
- **Test** : `npm run check:sandbox-continuity` vérifie le cycle complet sur une base temporaire.
