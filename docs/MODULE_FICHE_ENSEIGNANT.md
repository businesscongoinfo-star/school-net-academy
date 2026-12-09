# Fiche enseignant complète

> Module livré le 2026-12-09 · écran `/app/enseignants` · API `/api/teachers`

La fiche enseignant ne se limite plus à l'identité administrative : elle couvre
tout le dossier du personnel enseignant, y compris la rémunération et la photo.

## 1. Champs enregistrés

| Bloc | Champs |
| --- | --- |
| **Identité** | civilité/sexe (`gender`), date et lieu de naissance, nationalité, situation familiale |
| **Pièce & diplôme** | type de pièce (CNI, passeport, permis, autre), numéro, plus haut diplôme, spécialité |
| **Coordonnées** | e-mail, téléphone, adresse, ville |
| **Poste** | matière principale, statut (`actif`/`conge`/`parti`), date d'embauche, type de contrat (CDI, CDD, vacation, stage, bénévolat), notes |
| **Rémunération** | salaire mensuel (saisi en FCFA, stocké en unités mineures), banque, compte / Mobile Money |
| **Urgence** | personne à prévenir, téléphone |
| **Photo** | photo compressée (≤ 480 px) + vignette (≤ 112 px), stockées en `photo_url` / `photo_thumb` |
| **Automatique** | matricule `ENS-AAAA-NNN` unique par école, horodatages de création/mise à jour |

La devise utilisée est celle de l'école (`tenants.currency`, par défaut `XAF`).

## 2. API

| Méthode | Route | Rôle | Notes |
| --- | --- | --- | --- |
| `GET` | `/api/teachers?search&status&subject&contract` | admin, enseignant | statistiques : effectif, en poste, congés, matières, contrats, fiches avec photo, **masse salariale** |
| `GET` | `/api/teachers/:id` | admin, enseignant | fiche + classes titulaires + cours en ligne |
| `POST` | `/api/teachers` | admin | création, matricule généré, e-mail unique par école |
| `PATCH` | `/api/teachers/:id` | admin | modification partielle (salaire inclus) |
| `DELETE` | `/api/teachers/:id` | admin | refusé si l'enseignant est titulaire d'une classe |

### Confidentialité

La direction (`admin`) reçoit tout. Les autres profils reçoivent `null` pour
`salaire`, `bankName`, `bankAccount` et `idNumber` : ces données ne quittent
jamais le serveur pour un enseignant, et les parents n'ont pas accès à
l'annuaire du personnel (`403`).

### Journal d'audit

`enseignant.cree`, `enseignant.modifie`, `enseignant.supprime` — avec l'état
avant/après (nom, matricule, statut, salaire, contrat, champs modifiés).

## 3. Interface

* Modale unique en sections : **photo → état civil → coordonnées → poste → rémunération → urgence → notes**.
* Aperçu de la photo avant enregistrement, redimensionnement automatique côté navigateur (`lib/image.ts`).
* Liste : avatar photo, matricule, diplôme, contrat, filtres statut/contrat, recherche multi-critères.
* Bouton **Voir la fiche** : identité, pièce, diplôme, rémunération (direction), urgence, affectations, notes.
* Export CSV enrichi (matricule, naissance, nationalité, diplôme, contrat, ville, salaire — direction uniquement).

## 4. Migration

Migration idempotente au démarrage (`server/db.js`, `ensureColumn`) : les
colonnes sont ajoutées si absentes, aucune donnée existante n'est modifiée.
Les fiches antérieures restent valides et peuvent être complétées.
