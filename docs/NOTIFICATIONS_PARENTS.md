# Prévenir les familles à chaque mouvement

Règle du produit : **tout ce que l'établissement fait sur un élève génère une
notification in-app, un e-mail et un SMS au tuteur**. Le parent n'a pas à
demander, ni à ouvrir l'application pour l'apprendre.

## Le point d'entrée unique

`notifyGuardian(studentId, { kind, title, body, sms, link })` — `server/platform.js`.

Il retrouve le tuteur par trois chemins, dans cet ordre :

1. le **compte parent rattaché** à l'élève (`guardian_user_id`) ;
2. l'**e-mail de la fiche élève** (`guardian_email`), et les comptes portant
   cette adresse ;
3. à défaut, l'unique compte parent de l'établissement (démonstration seulement —
   jamais les informations d'une famille à une autre).

Le **téléphone** utilisé pour le SMS est celui de la fiche élève ; s'il manque,
celui du compte parent rattaché.

## Ce qui déclenche un message

| Domaine | Événement | `kind` |
| --- | --- | --- |
| Notes | note créée, note modifiée | `note` |
| Présences | absence, retard, correction de pointage | `presence` |
| Paiements | encaissement (espèces, mobile money, virement) | `paiement` |
| Facturation | facture émise, relance, remise | `facture` |
| Classe | changement de classe, affectation | `classe` |
| Cours en ligne | cours publié, devoir assigné | `cours` |
| Emploi du temps | modification de créneau | `emploi_du_temps` |
| Cantine | recharge, réservation | `cantine` |
| Bibliothèque | prêt, retard de retour | `bibliotheque` |
| Cartes scolaires | carte générée, réémise | `carte` |
| Inscriptions | dossier reçu, accepté, refusé | `admission` |

Chaque appel peut fournir un texte de SMS ; **s'il n'en fournit pas**, un texte est
composé automatiquement à partir du titre (`defaultSmsText`) : 160 caractères,
sans HTML ni caractère typographique exotique, préfixé « SchoolNet : ». Le SMS
part donc dans tous les cas — c'était le défaut corrigé : notes et présences
n'envoyaient qu'un e-mail.

## Réglages de l'établissement

**École → Paramètres → Notifications** : une matrice événement × canal (in-app,
e-mail, SMS). Par défaut tout est actif ; une école peut couper un canal pour un
type d'événement (par exemple SMS pour les notes, pour maîtriser son forfait).

## Vérifier que ça marche

- **Console → Journal d'e-mails** et **Journal SMS** : chaque envoi, son statut,
  son erreur.
- `/api/health` : `mail.pending`, `mail.failed`, `mail.lastError`.
- Audit technique : `npm run check` inclut « Chaque mouvement (note) part par
  e-mail ET par SMS ».

## Bonnes pratiques

1. **Renseigner l'e-mail et le téléphone du tuteur** à l'inscription : sans ces
   deux champs, aucun message ne peut partir.
2. Surveiller les **échecs** (adresse invalide, forfait SMS vide) depuis la console.
3. Ne pas couper le canal e-mail : c'est le seul qui ne dépend ni du forfait ni
   du téléphone de l'école.

> Cette liste reflète les écrans réellement branchés aujourd'hui. Règle de
> contribution : **tout nouvel écran qui touche un élève appelle `notifyStudent`**
> — le texte de SMS est facultatif, il sera composé automatiquement.
