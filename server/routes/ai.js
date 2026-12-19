import { Router } from 'express';
import { z } from 'zod';
import { parseBody, asyncHandler } from '../helpers.js';
import { aiConfig, aiReady } from '../settings.js';
import { supportContact } from '../content.js';

const router = Router();

// Assistant public gratuit : réponses prédéfinies sur la plateforme uniquement.
const KNOWLEDGE = [
  {
    keys: ['prix', 'tarif', 'abonnement', 'combien', 'offre', 'plan', 'payer', 'fcfa'],
    answer: "Les offres et leurs tarifs sont présentés sur la page « Tarifs ». "
      + "Les moyens de paiement disponibles dépendent du pays et de la configuration de l’établissement." ,
  },
  {
    keys: ['essai', 'gratuit', '7 jours', 'expire', 'bloque'],
    answer: "Votre établissement démarre avec **7 jours d'essai gratuit**. À la fin de l'essai, l'accès à "
      + "l'espace est bloqué et vous êtes redirigé vers la page d'abonnement : le déblocage est immédiat après "
      + "le paiement. La direction peut aussi demander une prolongation depuis l'espace plateforme.",
  },
  {
    keys: ['carte', 'qr', 'code-barres', 'nfc', 'badge', 'présence', 'presence', 'pointer'],
    answer: "Chaque élève reçoit automatiquement une **carte scolaire** avec QR code et code-barres Code 128 ; "
      + "un badge NFC peut y être associé depuis l'écran « Cartes scolaires ». Le scan signe la présence du jour, "
      + "avec détection des doublons. La carte s'imprime au format carte bancaire.",
  },
  {
    keys: ['sms', 'notification', 'parent', 'prévenir', 'prevenir'],
    answer: "Les parents reçoivent une **notification** et un **SMS** au numéro enregistré à chaque inscription "
      + "d'élève ou paiement encaissé. Les SMS partent par le fournisseur configuré (SMS_API_URL) ; sans "
      + "configuration, ils restent dans la boîte d'envoi de démonstration.",
  },
  {
    keys: ['mot de passe', 'oublié', 'oublie', 'connecter', 'connexion'],
    answer: "Utilisez « Mot de passe oublié ? » sur l'écran de connexion : un lien de réinitialisation valable "
      + "30 minutes est généré. Si le compte est celui de la direction, l'équipe plateforme peut aussi réinitialiser "
      + "l'accès depuis l'espace super administrateur.",
  },
  {
    keys: ['démo', 'demo', 'compte', 'tester'],
    answer: "Comptes de démonstration (mot de passe `demo1234`) : `direction@schoolnet.academy` (direction), "
      + "`prof.mbemba@schoolnet.academy` (enseignant), `parent.ondongo@schoolnet.academy` (parent) et "
      + "`superadmin@schoolnet.academy` (super administrateur).",
  },
  {
    keys: ['université', 'universite', 'faculté', 'faculte', 'filière', 'filiere', 'lmd', 'crédit', 'credit'],
    answer: "Le volet université gère les **facultés**, les **filières LMD** (L1 → M2), les **unités "
      + "d'enseignement** avec crédits, l'emploi du temps et les relevés de notes des étudiants.",
  },
  {
    keys: ['newsletter', 'campagne', 'email', 'e-mail', 'marketing'],
    answer: "Depuis l'espace super administrateur (rôle Marketing), vous composez des **campagnes newsletter**, "
      + "vous choisissez l'audience et vous suivez les abonnés. Le formulaire d'inscription est présent sur la "
      + "page d'accueil.",
  },
  {
    keys: ['sécurité', 'securite', 'données', 'donnees', 'sauvegarde'],
    answer: "Les mots de passe sont hachés avec scrypt, les sessions signées HttpOnly et chaque rôle est "
      + "cloisonné côté serveur. Sur Vercel, la base SQLite est éphémère : pour une production réelle, branchez "
      + "une base managée (Supabase, Neon ou Turso).",
  },
];

function localAnswer(question) {
  const text = String(question).toLowerCase();
  let best = null;
  let score = 0;
  KNOWLEDGE.forEach((entry) => {
    const hits = entry.keys.reduce((sum, key) => (text.includes(key) ? sum + 1 : sum), 0);
    if (hits > score) { score = hits; best = entry; }
  });
  if (best) return best.answer;
  const contact = supportContact();
  const contactText = contact.email ? ` écrivez à ${contact.email}`
    : contact.phone ? ` appelez le ${contact.phone}` : ' contactez votre établissement';
  const hoursText = contact.hours ? ` (${contact.hours})` : '';
  return "Je peux vous aider sur les élèves et étudiants, les paiements, les cartes scolaires (QR/NFC), "
    + "les présences, les abonnements et la newsletter. Précisez votre question ou"
    + `${contactText}${hoursText}.`;
}

router.post('/chat', asyncHandler(async (req, res) => {
  const data = parseBody(z.object({
    messages: z.array(z.object({
      role: z.enum(['user', 'assistant']),
      content: z.string().min(1).max(2000),
    })).min(1, 'Message requis.').max(20),
  }), req.body);

  const question = [...data.messages].reverse().find((message) => message.role === 'user')?.content ?? '';
  res.json({ reply: localAnswer(question), source: 'local' });
}));

/** État de l'assistant (modèle configuré, sans jamais exposer la clé). */
router.get('/status', (req, res) => {
  const config = aiConfig();
  res.json({
    configured: aiReady(),
    model: config.model,
    origin: config.origin,
    hint: config.hint,
    // Les erreurs historiques du fournisseur peuvent contenir des fragments de clé.
    lastCheck: config.lastCheck ? { ok: Boolean(config.lastCheck.ok), at: config.lastCheck.at ?? null } : null,
    fallback: 'Base de connaissances locale (français)',
  });
});

export default router;
