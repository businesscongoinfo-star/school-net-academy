/**
 * Point d'entrée serveur classique (Node) : `npm start`.
 * En serverless (Vercel), c'est `api/index.js` qui importe `server/app.js`.
 */
import { app, PORT, ready } from './app.js';
import { flush } from './persist.js';
import { persistenceMode } from './persist.js';
import { mailReady } from './settings.js';
import { flushMailQueue } from './mailer.js';

/*
 * Un envoi de notification ou une intégration qui échoue ne doit jamais arrêter
 * le serveur : on journalise et on continue de répondre aux écoles.
 */
process.on('unhandledRejection', (error) => {
  console.error('[promesse rejetée]', error?.message ?? error);
});

await ready;

const server = app.listen(PORT, '0.0.0.0', () => {
  console.log(`✔ School Net Academy — http://localhost:${PORT}`);
  console.log(`  Données   : ${process.env.DB_FILE || 'data/school-net.db'}`);
  console.log(`  Persistance : ${persistenceMode()}`);
  /*
   * Après un redémarrage, les messages restés en file (canal indisponible la
   * veille, redéploiement) repartent seuls dès qu'un fournisseur est actif.
   */
  if (mailReady()) setTimeout(() => { flushMailQueue({ limit: 20 }).catch(() => null); }, 3_000);
});

const shutdown = async () => {
  try { await flush(); } catch { /* ignoré */ }
  server.close(() => process.exit(0));
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
