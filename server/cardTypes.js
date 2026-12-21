import { normalizeInstitutionType } from './institution-types.js';

/**
 * Vocabulaire imprimé sur la carte selon le type d'établissement.
 * Les groupes mixtes gardent le profil individuel élève/étudiant.
 */
export function cardTypeForStudent({ institutionType, institutionKind, studentType } = {}) {
  const type = normalizeInstitutionType(institutionType, institutionKind);
  if (type === 'universite') return 'etudiant';
  if (type === 'institut') return 'etudiants';
  if (type === 'centre_formation') return 'apprenant';
  if (type === 'groupe_mixte') return studentType === 'etudiant' ? 'etudiant' : 'eleve';
  return 'eleve';
}
