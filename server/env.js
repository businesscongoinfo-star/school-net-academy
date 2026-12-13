/**
 * Complète la configuration selon l'hébergeur.
 *
 * Sur Render, l'adresse publique n'est connue qu'une fois le service créé :
 * la plateforme l'expose dans `RENDER_EXTERNAL_URL`. Sans cela, les liens
 * envoyés par e-mail (relances, reçus, notifications) pointeraient encore vers
 * l'ancienne adresse Vercel.
 *
 * Ce module doit être importé **en premier** : les autres modules lisent
 * `process.env.APP_URL` au chargement.
 */
const external = (process.env.RENDER_EXTERNAL_URL || '').trim();

if (external && !(process.env.APP_URL || '').trim()) {
  process.env.APP_URL = external.replace(/\/+$/, '');
}
