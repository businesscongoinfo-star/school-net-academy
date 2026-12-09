# Cours en ligne — programme détaillé

> Module livré le 2026-12-09 · écran `/app/cours` · API `/api/courses`

L'espace « Cours en ligne » permet désormais de décrire le **contenu réel** du
cours, et pas seulement une carte de catalogue.

## 1. Nouveautés

| Fonction | Détail |
| --- | --- |
| **Programme détaillé** | Chapitres, leçons, exercices, quiz et ressources, ordonnés, avec résumé et lien |
| **Compteurs automatiques** | `lessons_count` et `duration_hours` recalculés à partir des leçons (UI et carte du catalogue alignées) |
| **Durée en minutes** | Somme exacte convertie en heures décimales pour l'affichage |
| **Publication rapide** | `POST /api/courses/:id/publish` (bascule publié ↔ brouillon, journalisée) |
| **Fiche programme** | Modale : statut, nombre d'éléments, durée, inscrits, leçons publiées, description |
| **Filtres & stats** | Recherche, statut, niveau ; cartes « leçons au programme », « programmes détaillés », « heures » |

## 2. API

| Méthode | Route | Rôle |
| --- | --- | --- |
| `GET` | `/api/courses` | tous rôles internes — items + statistiques + niveaux + matières |
| `GET` | `/api/courses/:id` | détail du cours + programme + totaux |
| `POST` | `/api/courses` | admin / enseignant |
| `PATCH` | `/api/courses/:id` | admin / enseignant |
| `DELETE` | `/api/courses/:id` | admin / enseignant |
| `POST` | `/api/courses/:id/publish` | admin / enseignant — statut explicite ou bascule |
| `POST` | `/api/courses/:id/lessons` | ajout d'une leçon (position incrémentale) |
| `PATCH` | `/api/courses/:id/lessons/:lessonId` | modification (titre, type, durée, statut, résumé, lien) |
| `DELETE` | `/api/courses/:id/lessons/:lessonId` | suppression (compteurs remis à zéro si plus aucune leçon) |

Toutes les écritures sont journalisées : `cours.cree`, `cours.statut`,
`cours.lecon_creee`, `cours.lecon_modifiee`, `cours.lecon_supprimee`.

## 3. Table `course_lessons`

`id`, `course_id`, `school_id`, `title`, `kind` (`chapitre`|`lecon`|`exercice`|`quiz`|`ressource`),
`duration_minutes`, `position`, `status` (`publie`|`brouillon`), `resource_url`,
`summary`, `created_at`, `updated_at` — index `(course_id, position)`.

Création idempotente (`CREATE TABLE IF NOT EXISTS`) : aucune migration manuelle.

## 4. Interface

* Chaque carte de cours affiche le nombre réel de leçons, la durée calculée et
  un indicateur « programme détaillé : N éléments » (ou « à compléter »).
* Le titre et le bouton **Programme et leçons** ouvrent la fiche du cours.
* Dans la fiche : liste ordonnée, type coloré, durée, résumé, lien de ressource,
  édition et suppression leçon par leçon, formulaire d'ajout en bas.
* Le pied de la fiche permet de publier/dépublier sans quitter l'écran.

## 5. Compatibilité

Les cours existants restent inchangés : tant qu'aucune leçon n'est saisie, les
valeurs historiques `lessonsCount` / `durationHours` sont conservées et
affichées telles quelles.
