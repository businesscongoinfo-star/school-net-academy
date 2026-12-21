import type { CardDocumentType, SchoolCard } from './types';

export type CardVocabularySource = Pick<
  SchoolCard,
  'cardType' | 'institutionType' | 'institutionKind' | 'studentType'
>;

/**
 * Résout le vocabulaire de la carte à partir de la catégorie de l'établissement.
 * Les cartes d'un groupe mixte gardent le profil individuel élève/étudiant.
 */
export function cardDocumentType(card: CardVocabularySource): CardDocumentType {
  if (isCardDocumentType(card.cardType)) return card.cardType;

  switch (card.institutionType) {
    case 'universite': return 'etudiant';
    case 'institut': return 'etudiants';
    case 'centre_formation': return 'apprenant';
    case 'groupe_mixte': return card.studentType === 'etudiant' ? 'etudiant' : 'eleve';
    case 'creche':
    case 'garderie':
    case 'ecole':
    case 'college':
    case 'lycee':
      return 'eleve';
    default:
      if (card.institutionKind === 'universite') return 'etudiant';
      if (card.institutionKind === 'mixte') return card.studentType === 'etudiant' ? 'etudiant' : 'eleve';
      return card.studentType === 'etudiant' ? 'etudiant' : 'eleve';
  }
}

export function cardDocumentLabel(type: CardDocumentType): string {
  switch (type) {
    case 'etudiant': return 'Carte d’étudiant';
    case 'etudiants': return 'Carte des étudiants';
    case 'apprenant': return 'Carte d’apprenant';
    default: return 'Carte d’élève';
  }
}

export function cardCollectionLabel(type: CardDocumentType): string {
  switch (type) {
    case 'etudiant': return 'Cartes d’étudiants';
    case 'etudiants': return 'Cartes des étudiants';
    case 'apprenant': return 'Cartes d’apprenants';
    default: return 'Cartes d’élèves';
  }
}

export function cardPersonLabel(type: CardDocumentType): string {
  switch (type) {
    case 'apprenant': return 'Apprenant(e)';
    case 'etudiant':
    case 'etudiants': return 'Étudiant(e)';
    default: return 'Élève';
  }
}

function isCardDocumentType(value: unknown): value is CardDocumentType {
  return value === 'eleve' || value === 'etudiant' || value === 'etudiants' || value === 'apprenant';
}
