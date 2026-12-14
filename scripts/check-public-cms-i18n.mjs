// Exécution : node --experimental-strip-types scripts/check-public-cms-i18n.mjs
// Les textes vérifiés sont publics. Les nouvelles saisies du CMS doivent rester
// inchangées tant qu'une traduction vérifiée n'existe pas pour leur contenu.
import assert from 'node:assert/strict';
import { translatePublicCms } from '../web/src/lib/public-cms-translations.ts';

const sources = [
  'NOUVEAU |',
  'ÉCOLES & UNIVERSITÉS – 206 PAYS',
  "Bienvenue sur School Net Academy, la plateforme intelligente qui simplifie et modernise la gestion des établissements scolaires et universitaires.\n\nÉlèves, étudiants, facultés, emplois du temps, bibliothèque, présences, paiements et résultats : retrouvez tous vos outils de gestion dans un espace unique, accessible partout et à tout moment.\n\nPour le primaire, le secondaire et l'enseignement supérieur.",
  "Créez votre établissement en 3 minutes — 7 jours d'essai gratuit, sans carte bancaire. Trois profils de démonstration restent disponibles pour explorer immédiatement.",
  'Une plate-forme de gestion des officine ',
  "Une plate-forme D'envoi d'argent et création de carte visa virtuelle",
];
for (const source of sources) {
  assert.equal(translatePublicCms(source, 'fr'), source);
  for (const lang of ['en', 'sw', 'ar', 'pt']) {
    const output = translatePublicCms(source, lang);
    assert.ok(output && output !== source, `${lang}: texte non traduit`);
    const edited = `${source} Texte modifié.`;
    assert.equal(translatePublicCms(edited, lang), edited, `${lang}: texte modifié altéré`);
  }
}
console.log('Traductions CMS publiques et repli sur textes modifiés : OK');
