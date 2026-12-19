import { existsSync, readFileSync, statSync } from 'node:fs';

const assets = [
  ['video', 'web/dist/videos/school-net-academy-presentation.mp4', 1024 * 1024, 32 * 1024 * 1024],
  ['poster', 'web/dist/videos/school-net-academy-presentation-poster.jpg', 30 * 1024, 1024 * 1024],
  ['sous-titres', 'web/dist/videos/school-net-academy-presentation-fr.vtt', 1024, 64 * 1024],
];

for (const [label, path, min, max] of assets) {
  if (!existsSync(path)) throw new Error(`Vidéo publique : fichier ${label} absent du build (${path}).`);
  const size = statSync(path).size;
  if (size < min || size > max) throw new Error(`Vidéo publique : taille inattendue pour ${label} (${size} octets).`);
}

const subtitles = readFileSync(assets[2][1], 'utf8');
if (!subtitles.startsWith('WEBVTT\n') || (subtitles.match(/ --> /g) ?? []).length < 20) {
  throw new Error('Vidéo publique : fichier de sous-titres WebVTT incomplet.');
}

const landing = readFileSync('web/src/pages/Landing.tsx', 'utf8');
const content = readFileSync('web/src/lib/content.ts', 'utf8');
const cms = readFileSync('web/src/pages/platform/ContentTab.tsx', 'utf8');
for (const expected of ['content.video.enabled', 'content.video.url', 'content.video.posterUrl', 'content.video.subtitlesUrl', 'controls']) {
  if (!landing.includes(expected)) throw new Error(`Vidéo publique : intégration dynamique manquante (${expected}).`);
}
for (const expected of [
  'school-net-academy-presentation.mp4',
  'school-net-academy-presentation-poster.jpg',
  'school-net-academy-presentation-fr.vtt',
]) {
  if (!content.includes(expected)) throw new Error(`Vidéo publique : valeur par défaut absente (${expected}).`);
}
if (!cms.includes("id: 'video'") || !cms.includes('draft.video.url')) {
  throw new Error('Vidéo publique : la section vidéo du CMS ne permet pas de modifier le média.');
}
if (!/preload=["']none["']/.test(landing)) {
  throw new Error('Vidéo publique : le MP4 doit rester hors du chargement initial de la page.');
}

console.log(`✓ Vidéo publique — MP4 différé, affiche, lecteur accessible, sous-titres et réglages CMS contrôlés (${(statSync(assets[0][1]).size / 1024 / 1024).toFixed(1)} Mo).`);
