/**
 * Application Express (API + interface compilée).
 * Exportée sans `listen()` pour pouvoir tourner en serverless (Vercel) ou en serveur Node.
 */
import { publicNationalExamRouter, nationalExamRouter } from './routes/national-exams.js';
import { partnerNationalExamRouter } from './routes/partner-national-exams.js';
import './env.js';
import { publicAppUrl } from './env.js';
import express from 'express';
import compression from 'compression';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { migrate, isEmpty, isDirty, onWrite, backfillSchools, dbFile } from './db.js';
import { restore, flush, scheduleSync, persistenceStatus, persistenceMode, writeGuard } from './persist.js';
import { supabaseStatus, syncAuthUser } from './supabase.js';
import { mailerStatus, senderDiagnostics, explainMailError, senderAdvice, mailDeliverySummary, probeRelay } from './mailer.js';
import { monerailsConfig } from './momo.js';
import { providers as paymentProviders } from './paymentNetwork.js';
import { getSetting } from './settings.js';
import { seed, resetDatabase, needsRepair } from './seed.js';
import { demoSeedAllowed, purgeDemoData } from './demo.js';
import { studentPortalEnabled } from './flags.js';
import studentPortalRoutes from './routes/student-portal.js';
import { requireAuth, verifyPassword, createSession, hashPassword, userFromRequest } from './auth.js';
import { recentActivity } from './helpers.js';
import { get as dbGet, db as rawDb } from './db.js';
import { requestLogger, recordRequest as requestLoggerReport, recent as recentRequests } from './diagnostics.js';
import { recordRequest as recordPlatformMetric, flushMetrics, pruneMetrics } from './metrics.js';
import { recordPageView } from './page-views.js';

import authRoutes from './routes/auth.js';
import dashboardRoutes from './routes/dashboard.js';
import studentRoutes from './routes/students.js';
import parentRoutes from './routes/parents.js';
import classRoutes from './routes/classes.js';
import teacherRoutes from './routes/teachers.js';
import admissionRoutes from './routes/admissions.js';
import paymentRoutes from './routes/payments.js';
import courseRoutes from './routes/courses.js';
import announcementRoutes from './routes/announcements.js';
import gradeRoutes from './routes/grades.js';
import reportSignatureRoutes from './routes/report-signatures.js';
import subjectRoutes from './routes/subjects.js';
import residenceRoutes from './routes/residences.js';
import metaRoutes from './routes/meta.js';
import { facultiesRouter, programsRouter, unitsRouter } from './routes/university.js';
import scheduleRoutes from './routes/schedules.js';
import libraryRoutes from './routes/library.js';
import attendanceRoutes from './routes/attendance.js';
import attendanceCronRoutes from './routes/cron.js';
import { runAutomaticAbsenceJob } from './attendanceAutomation.js';
import cardRoutes from './routes/cards.js';
import analyticsRoutes from './routes/analytics.js';
import searchRoutes from './routes/search.js';
import dataRoutes from './routes/data.js';
import teamRoutes from './routes/team.js';
import canteenRoutes from './routes/canteen.js';
import { moduleForPath, userCanAccessStaffModule } from './roles.js';
import { enabledModuleCodesForUser, isModuleEnabled, modulesForTenant } from './modules.js';
import moduleRoutes, { auditRouter } from './routes/modules.js';
import supportRoutes from './routes/support.js';
import messageRoutes from './routes/messages.js';
import platformRoutes, { ensurePlatformSeed } from './routes/platform.js';
import financeRoutes from './routes/finance.js';
import webhookRoutes from './routes/webhooks.js';
import resourceShopRoutes, { resourceShopEmailRouter } from './routes/resource-shop.js';
import smsGatewayRoutes from './routes/gateway.js';
import notificationRoutes from './routes/notifications.js';
import pushRoutes from './routes/push.js';
import newsletterRoutes from './routes/newsletter.js';
import ministryRoutes from './routes/ministry.js';
import testimonialRoutes from './routes/testimonials.js';
import { installManifest, platformLogoImage } from './pwaManifest.js';
import aiRoutes from './routes/ai.js';
import tutorRoutes from './routes/tutor.js';
import dictionaryRoutes from './routes/dictionary.js';
import { calendarRouter, calendarCountryRouter } from './routes/calendar.js';
import staffCardsRouter from './routes/staff-cards.js';
import { backfillStaffCards } from './staffCards.js';
import { requireTenantFeature } from './tenant-features.js';
import { publicRouter as contentRoutes, adminRouter as contentAdminRoutes } from './routes/content.js';
import publicDirectoryRoutes from './routes/public.js';
import schoolProfileRoutes from './routes/school.js';
import schoolsRoutes from './routes/schools.js';
import verifyRoutes from './routes/verify.js';
import { tenantOf, accessStateFor, ensureSuperAdmins, pruneDemoStaff } from './platform.js';
import { businessMovementMiddleware, captureBusinessMovementContext } from './business-alerts.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST_DIR = path.join(__dirname, '..', 'web', 'dist');
const PORT = Number(process.env.PORT || 3000);

/**
 * Démarrage asynchrone, exécuté une seule fois par instance :
 *   1. restauration de l'instantané Supabase (persistance réelle) ;
 *   2. migration du schéma SQLite local ;
 *   3. données de démonstration si la base est vide ;
 *   4. compte super administrateur réel (variables d'environnement) ;
 *   5. première sauvegarde.
 * `ready` est attendu avant de servir la moindre requête (voir api/index.js).
 */
let bootResult = null;

export const ready = (async () => {
  // Chaque étape est isolée : un incident (Supabase lent, jeu de démonstration
  // incomplet…) ne doit jamais empêcher le service de démarrer. L'état détaillé
  // est publié dans /api/health (boot.steps) pour le diagnostic.
  const steps = {};
  const step = async (name, fn) => {
    try {
      const value = await fn();
      steps[name] = value ?? 'ok';
      return value;
    } catch (error) {
      const message = String(error?.message ?? error);
      // Localisation compacte (fichier:ligne) pour diagnostiquer sans exposer la pile.
      const stack = String(error?.stack ?? '').split(String.fromCharCode(10));
      const frame = stack.find((line) => line.includes('server/') || line.includes('server\\')) ?? '';
      const found = frame.match(/server[\\/][^):]+:\d+/);
      const where = found ? found[0].split('\\').join('/') : '';
      steps[name] = where ? `échec : ${message} (${where})` : `échec : ${message}`;
      console.error(`[boot] ${name} :`, error);
      return null;
    }
  };

  const restored = await step('restore', () => restore());
  await step('migrate', () => { migrate(); return 'ok'; });
  onWrite(() => scheduleSync());

  // En production, aucun jeu de démonstration : les établissements réels
  // créent leur espace depuis /inscription. La démo reste disponible en local
  // (développement, audit, capture d'écran) et sur demande (SEED_DEMO=1).
  // Jamais de données fictives quand la base est partagée (Supabase) ou en
  // production : la base d'un établissement réel ne doit être ni remplie ni
  // réinitialisée par un démarrage à froid.
  const allowDemo = demoSeedAllowed() && persistenceMode() === 'local';
  const forceSeed = process.env.SEED === 'force' && allowDemo;
  const repair = allowDemo && needsRepair();
  if (allowDemo && (forceSeed || repair || isEmpty())) {
    await step('seed', () => {
      if ((forceSeed || repair) && !isEmpty()) resetDatabase();
      console.log(repair && !forceSeed
        ? '→ Base de démonstration incomplète détectée : régénération…'
        : '→ Initialisation des données de démonstration…');
      seed();
      return repair && !forceSeed ? 'réparée' : 'ok';
    });
  }
  // Le jeu de démonstration est inséré après la migration : on rejoue le
  // rattachement à l'école (idempotent) pour qu'une base neuve reste exploitable.
  await step('backfill', () => { backfillSchools(); return 'ok'; });
  if (!allowDemo) {
    // Une base de production peut encore contenir l'ancien jeu de démonstration.
    await step('purgeDemo', () => {
      const result = purgeDemoData();
      if (result.empty) return 'aucune donnée de démonstration';
      return `-${result.tenants} établissement(s), -${result.users} compte(s)`;
    });
  }
  await step('platformSeed', () => { ensurePlatformSeed(); return 'ok'; });
  await step('paymentNetwork', () => { paymentProviders(); return 'Monerails seul'; });
  const prunedStaff = await step('pruneStaff', () => pruneDemoStaff());
  if (prunedStaff?.length) console.log('[boot] comptes de démonstration retirés :', prunedStaff.join(', '));

  const admins = await step('superAdmin', () => ensureSuperAdmins());
  await step('staffCards', () => { backfillStaffCards(); return 'ok'; });
  const superAdmin = admins?.primary ?? null;
  if (admins) {
    // Miroir Supabase Auth (récupération de mot de passe) : jamais bloquant pour
    // le démarrage — un Supabase lent ne doit pas retarder le service.
    for (const account of [admins.primary, ...admins.aliases]) {
      if (!account) continue;
      void syncAuthUser({
        email: account.email,
        password: process.env.SUPERADMIN_PASSWORD,
        name: process.env.SUPERADMIN_NAME || 'Super administrateur',
      }).catch(() => null);
    }
  }

  bootResult = {
    restored,
    superAdmin,
    superAdminAliases: admins?.aliases?.map((account) => account.email) ?? [],
    persistence: persistenceMode(),
    users: (() => { try { return dbGet('SELECT COUNT(*) AS c FROM users')?.c ?? 0; } catch { return null; } })(),
    counts: (() => {
      try {
        return {
          students: dbGet('SELECT COUNT(*) AS c FROM students')?.c ?? 0,
          classes: dbGet('SELECT COUNT(*) AS c FROM classes')?.c ?? 0,
          teachers: dbGet('SELECT COUNT(*) AS c FROM teachers')?.c ?? 0,
        };
      } catch { return null; }
    })(),
    steps,
  };
  await step('flush', () => (isDirty() ? flush() : null));

  // Garde-fou : une base posée dans /tmp sans persistance distante disparaît au
  // redémarrage. On le signale clairement (journal + /api/health) plutôt que de
  // laisser croire que les données sont conservées.
  try {
    const file = dbFile();
    if (persistenceMode() === 'local' && file.startsWith('/tmp')) {
      const warning = 'Base éphémère sans persistance distante : définissez SUPABASE_URL et '
        + 'SUPABASE_SERVICE_ROLE_KEY, ou déplacez DB_FILE sur un disque persistant. '
        + 'Les données seront perdues au prochain redémarrage.';
      steps.warning = warning;
      console.warn('[boot]', warning);
    }
  } catch { /* le contrôle ne doit pas empêcher le démarrage */ }

  console.log('[boot]', JSON.stringify(bootResult));
  return bootResult;
})().catch((error) => {
  const message = String(error?.message ?? error);
  console.error('[boot] échec :', error);
  // On laisse l'application démarrer : mieux vaut un service dégradé qu'un 500 total.
  // L'erreur reste visible dans /api/health (champ boot.error) pour le diagnostic.
  bootResult = {
    restored: null,
    superAdmin: null,
    persistence: persistenceMode(),
    users: (() => { try { return dbGet('SELECT COUNT(*) AS c FROM users')?.c ?? 0; } catch { return null; } })(),
    error: message,
  };
  return bootResult;
});

export const bootInfo = () => bootResult;

/**
 * Mur d'abonnement : quand l'essai gratuit est terminé (ou le compte suspendu),
 * les routes métier répondent 402 et le front redirige vers l'espace d'abonnement.
 */
/**
 * Fixe `req.schoolId` pour toute requête authentifiée : c'est l'unique source de
 * vérité du cloisonnement. Les routeurs doivent filtrer avec `schoolScope(req.user)`
 * et écrire `school_id` à la création d'une ligne.
 */
function schoolGate(req, res, next) {
  req.schoolId = req.user?.schoolId ?? req.user?.tenantId ?? null;
  captureBusinessMovementContext(req);
  next();
}

/**
 * Module actif pour l'établissement (coupé par la plateforme ou par l'école) :
 * la route répond 403 au lieu de laisser croire que la fonctionnalité existe.
 */
function moduleGate(code) {
  return (req, res, next) => {
    // Les demandes personnelles et le calendrier de l’équipe ne sont pas des
    // pointages élèves : ils restent disponibles aux membres du personnel même
    // si le service Présences de l’établissement est désactivé.
    const routePath = String(req.path ?? '').split('?')[0];
    if (code === 'presences' && /^\/team(?:\/|$)/.test(routePath)) return next();
    const tenantId = req.schoolId ?? req.user?.tenantId ?? null;
    const tenant = tenantId ? dbGet('SELECT * FROM tenants WHERE id = ?', tenantId) : null;
    if (tenant && !isModuleEnabled(tenant, code)) {
      return res.status(403).json({
        error: `Le service « ${code} » est désactivé pour votre établissement. Contactez la super-administration pour demander un changement.`,
        code: 'MODULE_INACTIF',
      });
    }
    next();
  };
}

/**
 * Cloisonnement des comptes du personnel et des enseignants rattachés à un
 * rôle : chacun n'accède qu'aux domaines de son poste. La direction (rôle
 * `admin`), les parents et les enseignants historiques sans poste restent distincts.
 */
function staffGate(req, res, next) {
  const user = req.user;
  if (!user || (user.role !== 'staff' && user.role !== 'teacher')) return next();
  const module = moduleForPath(req.originalUrl || req.url);
  if (!module) return next();
  if (!userCanAccessStaffModule(user, module)) {
    return res.status(403).json({
      error: `Votre rôle (${user.staffRoleLabel ?? 'personnel'}) ne donne pas accès à ce domaine. Contactez la direction pour une évolution de votre accès.`,
      code: 'ACCES_MODULE_REFUSE',
    });
  }
  next();
}

function tenantGate(req, res, next) {
  if (!req.user?.tenantId) return next();
  const access = accessStateFor(req.user, tenantOf(req.user));
  if (access.blocked) {
    /*
     * Message adapté au motif : essai terminé, abonnement arrivé à échéance ou
     * compte suspendu. L'échéance est calculée à chaque requête (`paid_until`),
     * donc la fermeture est immédiate, sans attendre une tâche de nuit.
     */
    const error = access.status === 'essai_expire'
      ? "Votre essai gratuit de 7 jours est terminé. Choisissez une offre pour retrouver l'accès."
      : access.status === 'suspendu'
        ? "L'accès de votre établissement est suspendu. Contactez notre équipe pour le rétablir."
        : "Votre abonnement est arrivé à échéance. Renouvelez-le pour retrouver immédiatement l'accès à votre espace.";
    res.status(402).json({ error, code: 'ABONNEMENT_REQUIS', access });
    return;
  }
  next();
}

const app = express();
app.disable('x-powered-by');
/*
 * Derrière le proxy de Render/Vercel, un seul relais de confiance ajoute
 * `X-Forwarded-For`. En déclarant un seul saut de confiance, `req.ip` devient
 * l'IP réelle du client (le dernier maillon ajouté par le proxy), que le client
 * ne peut pas forger en préfixant l'en-tête. Les routes doivent utiliser `req.ip`
 * plutôt que de lire `x-forwarded-for` elles-mêmes (sinon la première entrée,
 * contrôlée par l'appelant, rend les limites anti-abus contournables).
 */
app.set('trust proxy', 1);
// Compresse les réponses textuelles (JSON, HTML, CSS et JS) pour réduire le
// temps de transfert sur mobile et les coûts de bande passante. Le CDN peut
// toujours servir ses copies mises en cache; `compression` ajoute Vary correctement.
app.use(compression({ threshold: 1024, level: 5 }));

/**
 * Routage Vercel : la fonction serverless vit sur `/api` (un seul segment).
 * `vercel.json` réécrit `/api/<chemin>` en `/api?__p=<chemin>` ; on reconstitue
 * ici l'URL d'origine pour que les routeurs Express fonctionnent normalement,
 * quel que soit le nombre de segments (ex. /api/auth/login, /api/grades/results).
 */
app.use((req, res, next) => {
  const raw = String(req.url ?? '');
  const [, rawQuery = ''] = raw.split('?');
  if (rawQuery) {
    const params = new URLSearchParams(rawQuery);
    const encoded = params.get('__p');
    if (encoded) {
      params.delete('__p');
      const search = params.toString();
      req.url = `/api/${encoded.replace(/^\/+/, '')}${search ? `?${search}` : ''}`;
      // Express/parseurl met en cache l'URL analysée : on l'invalide pour que
      // le routage utilise bien le chemin reconstitué.
      req._parsedUrl = undefined;
    }
  }
  next();
});

/**
 * Fenêtre d'écriture exclusive (verrou Supabase + remise à niveau + publication
 * avant réponse). Montée avant les routeurs : toute requête POST/PUT/PATCH/DELETE
 * qui touche /api est sérialisée avec les autres instances.
 */
/**
 * Adresse de webhook demandée à OPT Gateway : `/webhook_optgateway.php`.
 * Elle est réécrite vers le gestionnaire signé `/api/webhooks/optgateway`
 * (même vérification de signature). Seul POST est accepté : jamais une page HTML 200.
 */
app.all('/webhook_optgateway.php', (req, res, next) => {
  if (req.method !== 'POST') {
    res.set('Allow', 'POST');
    return res.status(405).json({ error: 'methode_non_autorisee' });
  }
  const query = req.url.indexOf('?');
  req.url = '/api/webhooks/optgateway' + (query === -1 ? '' : req.url.slice(query));
  next();
});

app.use(writeGuard());
// Les alertes métier partent à la fin de la réponse, après la barrière de persistance.
app.use(businessMovementMiddleware);

/** Webhooks opérateurs : corps brut nécessaire au calcul de la signature HMAC,
 *  donc montés avant le parseur JSON global. Aucune session requise. */
app.use('/api/webhooks', webhookRoutes);
/*
 * Passerelle SMS « téléphone de l'école » : appelée par le téléphone de
 * l'établissement (jeton dédié), pas par un navigateur. Aucun service payant.
 */
app.use('/api', smsGatewayRoutes);

// L'annuaire public reçoit des photos et des pièces jointes (1 Mo par
// document) : la limite est relevée pour ces seules routes, avant le parseur
// général. Le reste de l'API garde 1 Mo.
app.use('/api/public', express.json({ limit: '16mb' }));
// Taille bornée pour les pièces personnelles PDF/images (base64, 2 Mo max).
app.use('/api/student-portal/students', requireAuth, (req, res, next) => {
  if (req.user?.role !== 'admin') return res.status(403).json({ error: 'Accès interdit.' });
  next();
}, express.json({ limit: '3mb' }));
// Les ressources pédagogiques acceptent des fichiers PDF et Office base64 de
// 2 Mo maximum; la limite supérieure ne s'applique qu'à ces routes.
app.use('/api/resource-shop/resources', express.json({ limit: '3mb' }));
// Couvertures (1,5 Mo) et supports (5 Mo) des ouvrages et cours : base64, limite bornée.
app.use(['/api/library/books', '/api/courses'], express.json({ limit: '8mb' }));
// Modèle officiel du bulletin (photo ou scan, 1,5 Mo maximum) envoyé par la direction.
app.use('/api/school/report-profile/model-requests', requireAuth, express.json({ limit: '3mb' }));
// Taille bornée, réservée au tuteur authentifié pour les images et l'audio.
app.use(['/api/learning/tutor/question', '/api/learning/tutor/transcribe'], requireAuth, express.json({ limit: '4mb' }));

app.use(express.json({ limit: '1mb' }));

/*
 * Politique de sécurité du contenu. Posée ici pour TOUTES les réponses, y compris
 * sur Render (le serveur Node sert l'app en production ; `vercel.json` ne couvre
 * que Vercel). Elle autorise les data/blob URLs très utilisées par l'app (photos
 * base64, QR codes, génération PDF) et les styles en ligne de React.
 *
 * Déployée d'abord en « Report-Only » : elle n'empêche rien mais signale les
 * violations réelles, afin de passer ensuite en mode bloquant sans risquer de
 * casser une page. Les routes qui servent des pièces jointes isolées
 * (schoolMedia.js, resource-shop.js) posent leur propre CSP stricte, qui écrase
 * celle-ci sur ces seules réponses.
 */
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'self'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob: data:",
  "font-src 'self' data:",
  "style-src 'self' 'unsafe-inline'",
  "script-src 'self'",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "form-action 'self'",
].join('; ');

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', req.path === '/activation-etudiant' ? 'no-referrer' : 'strict-origin-when-cross-origin');
  if (req.path === '/activation-etudiant') res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), geolocation=()');
  // HSTS : uniquement en production (jamais en HTTP local), pour forcer HTTPS.
  if (process.env.NODE_ENV === 'production') {
    res.setHeader('Strict-Transport-Security', 'max-age=63072000; includeSubDomains; preload');
  }
  res.setHeader('Content-Security-Policy-Report-Only', CONTENT_SECURITY_POLICY);
  next();
});

/**
 * Persistance : après chaque requête qui a écrit en base, on pousse l'instantané
 * vers Supabase. `waitUntil` maintient la fonction serverless en vie le temps de
 * l'envoi, même une fois la réponse terminée.
 */
app.use((req, res, next) => {
  res.on('finish', () => {
    if (!isDirty()) return;
    try {
      const pending = flush();
      if (process.env.VERCEL) {
        import('@vercel/functions')
          .then(({ waitUntil }) => waitUntil(pending))
          .catch(() => pending);
      }
    } catch { /* ignoré : la prochaine requête réessaiera */ }
  });
  next();
});

/* ----------------------------- API ----------------------------- */

// Aucun rôle étudiant ne doit atteindre par accident un ancien routeur dont
// le contrôle autorise par défaut tous les profils non parents.
app.use('/api', (req, res, next) => {
  const user = userFromRequest(req);
  if (user?.role !== 'student') return next();
  const path = req.path;
  if (path === '/auth/logout') return next();
  if (path === '/resource-shop/email-download' || path.startsWith('/resource-shop/email-download/')) return next();
  if (studentPortalEnabled() && (path === '/auth/me' || path === '/auth/login' || path === '/auth/password'
      || path === '/auth/mfa/verify' || path === '/auth/mfa/pending'
      || path === '/auth/email-code/pending' || path.startsWith('/auth/email-code/')
      || path === '/student-portal' || path.startsWith('/student-portal/')
      || path === '/resource-shop' || path.startsWith('/resource-shop/')
      || path === '/messages' || path.startsWith('/messages/')
      || path === '/learning/tutor' || path.startsWith('/learning/tutor/'))) return next();
  return res.status(403).json({ error: 'Accès non autorisé pour ce profil.' });
});

app.use(requestLogger);

/**
 * Supervision : chaque requête /api alimente un compteur agrégé en mémoire
 * (méthode, route normalisée, statut, durée). Aucune écriture SQLite ici : la
 * consolidation se fait une fois par minute (voir ./metrics.js), afin de ne pas
 * dégrader le temps de réponse sur mobile.
 */
app.use((req, res, next) => {
  if (!req.path.startsWith('/api') || req.path === '/api/page-views'
      || req.path === '/api/platform/page-views') return next();
  const started = process.hrtime.bigint();
  res.on('finish', () => {
    try {
      recordPlatformMetric(req, res, Number(process.hrtime.bigint() - started) / 1e6);
    } catch { /* la supervision ne casse jamais une requête */ }
  });
  next();
});

// Endpoint sans authentification pour compter les pages ouvertes. Il ne reçoit
// que l'objet JSON vide, ne lit aucun en-tête d'identification et renvoie
// uniquement l'état du compteur; les URL de page ne sont jamais transmises.
app.post('/api/page-views', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const body = req.body;
  const isEmptyBody = body !== null && typeof body === 'object'
    && !Array.isArray(body) && Object.keys(body).length === 0;
  if (!isEmptyBody) return res.status(400).json({ error: 'Aucune donnée de page ne doit être envoyée.' });
  try {
    await recordPageView();
    return res.status(204).end();
  } catch {
    return res.status(503).json({ error: 'Le compteur de vues est momentanément indisponible.' });
  }
});

// Consolidation périodique et purge des relevés anciens (30 jours).
try {
  const timer = setInterval(() => { try { flushMetrics(); } catch { /* ignoré */ } }, 60000);
  if (typeof timer.unref === 'function') timer.unref();
  // Relevés de supervision uniquement (aucune donnée d'établissement) :
  // conservation d'un an pour garder un historique de diagnostic.
  pruneMetrics(365);
} catch { /* environnement sans minuteur */ }

// Pointage automatique des absences : minuteur interne, en plus du ping planifié
// (GitHub Actions) qui réveille le service gratuit. Tant que le processus est
// éveillé, les absences échues sont créées toutes les ATTENDANCE_TICK_MINUTES
// minutes (défaut 5 ; 0 désactive). Le verrou partagé de persistance et les
// marqueurs idempotents empêchent tout doublon avec le ping externe.
try {
  const tickMinutes = Number(process.env.ATTENDANCE_TICK_MINUTES ?? 5);
  if (Number.isFinite(tickMinutes) && tickMinutes > 0 && process.env.NODE_ENV !== 'test') {
    const runTick = () => { runAutomaticAbsenceJob().catch(() => { /* journalisé dans la tâche */ }); };
    const attendanceTimer = setInterval(runTick, tickMinutes * 60_000);
    if (typeof attendanceTimer.unref === 'function') attendanceTimer.unref();
    // Premier passage peu après le démarrage, sans bloquer le boot.
    const warmup = setTimeout(runTick, 30_000);
    if (typeof warmup.unref === 'function') warmup.unref();
  }
} catch { /* environnement sans minuteur */ }

/**
 * Cache court de la sonde de santé : elle interroge plusieurs tables et le DNS
 * du domaine d'expédition à chaque appel. Dix secondes suffisent pour un
 * diagnostic, et cela évite de payer ce travail à chaque surveillance.
 */
let healthCache = { at: 0, body: null };

/*
 * `&url=` : sonde une URL de relais précise sans l'enregistrer — indispensable
 * pour diagnostiquer avant configuration. Restreinte aux déploiements Apps
 * Script (`script.google.com/macros/s/…/exec`) : on n'ouvre ni proxy HTTP
 * générique ni accès à d'autres hôtes, et aucune donnée de l'application n'est
 * transmise au service interrogé.
 */
async function relayProbeFor(rawUrl, configuredUrl) {
  const raw = String(rawUrl ?? '').trim();
  if (!raw) return probeRelay(configuredUrl);
  let allowed = false;
  try {
    const candidate = new URL(raw);
    allowed = candidate.protocol === 'https:'
      && candidate.host === 'script.google.com'
      && /^\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(candidate.pathname);
  } catch { allowed = false; }
  if (!allowed) {
    return {
      url: null, ok: false, ms: 0, loginPage: false,
      error: 'Sonde refusée : seuls les déploiements Apps Script '
        + '(https://script.google.com/macros/s/…/exec) peuvent être testés.',
    };
  }
  return probeRelay(raw);
}

app.get('/api/health', async (req, res) => {
  // La sonde publique ne divulgue ni état interne, ni informations sur les clients.
  const requester = userFromRequest(req);
  if (process.env.NODE_ENV === 'production' && (!requester || requester.status !== 'actif' || !['owner', 'manager'].includes(requester.platformRole))) {
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ ok: true, service: 'school-net-academy', build: (process.env.RENDER_GIT_COMMIT || process.env.VERCEL_GIT_COMMIT_SHA || 'local').slice(0, 7) });
  }

  // `?relay=1` : sonde active du relais e-mail (appel sortant), pour vérifier
  // depuis un navigateur ce que le serveur voit réellement. Jamais en cache ni
  // dans le corps mémorisé, afin de ne pas ralentir la surveillance.
  const withRelay = String(req.query.relay ?? '') === '1';

  const cached = Date.now() - healthCache.at < 10_000 ? healthCache.body : null;
  if (cached) {
    res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=10');
    // L'URL du relais n'est pas publiée dans /api/health (elle contient un
    // déploiement nominatif) : la sonde la relit depuis la configuration.
    const relayProbe = withRelay
      ? await relayProbeFor(req.query.url, mailerStatus().relayUrl)
      : undefined;
    res.json({ ...cached, ...(relayProbe ? { relayProbe } : {}), time: new Date().toISOString() });
    return;
  }
  const persistence = persistenceStatus();
  const mail = mailerStatus();
  const sender = await senderDiagnostics().catch(() => null);
  const body = {
    ok: true,
    service: 'school-net-academy',
    time: new Date().toISOString(),
    // Empreinte du build déployé : permet de vérifier en un appel qu'une mise
    // en production a bien pris (et pas un artefact en cache).
    // Render expose RENDER_GIT_COMMIT, Vercel VERCEL_GIT_COMMIT_SHA.
    build: (process.env.RENDER_GIT_COMMIT || process.env.VERCEL_GIT_COMMIT_SHA || 'local').slice(0, 7),
    persistence: persistence.mode,
    snapshot: {
      version: persistence.version,
      lastSyncAt: persistence.lastSyncAt,
      error: persistence.lastError,
      lease: persistence.lease,
    },
    supabase: supabaseStatus().configured,
    // Santé du schéma : une instance qui aurait rechargé un instantané ancien
    // peut manquer des tables récentes (cantine, personnel). Ce contrôle public
    // ne contient aucune donnée personnelle, seulement des noms de tables.
    schema: (() => {
      try {
        const tables = rawDb.prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
        ).all().map((row) => row.name);
        const columns = rawDb.prepare('PRAGMA table_info(users)').all().map((row) => row.name);
        const expected = ['canteen_menus', 'canteen_subscriptions', 'canteen_servings'];
        return {
          tables: tables.length,
          hasStaffRole: columns.includes('staff_role'),
          missingTables: expected.filter((table) => !tables.includes(table)),
        };
      } catch (error) {
        return { error: String(error?.message ?? error) };
      }
    })(),
    // Cloisonnement : combien d'écoles, combien de lignes sans école. Une ligne
    // orpheline est invisible dans les écrans (tableau de bord à zéro) : ce
    // compteur public, sans donnée personnelle, rend le cas détectable.
    scope: (() => {
      try {
        const tenants = rawDb.prepare('SELECT id FROM tenants').all();
        const missing = {};
        for (const table of ['students', 'classes', 'teachers', 'payments', 'grades', 'attendance']) {
          missing[table] = rawDb.prepare(
            `SELECT COUNT(*) AS n FROM ${table} WHERE school_id IS NULL OR school_id = ''`,
          ).get()?.n ?? 0;
        }
        return {
          schools: tenants.length,
          accountsWithoutSchool: rawDb.prepare(
            "SELECT COUNT(*) AS n FROM users WHERE (tenant_id IS NULL OR tenant_id = '') AND platform_role IS NULL",
          ).get()?.n ?? 0,
          rowsWithoutSchool: missing,
        };
      } catch (error) {
        return { error: String(error?.message ?? error) };
      }
    })(),
    email: mail.configured ? mail.provider : 'non configuré',
    // Diagnostic d'envoi : un `curl /api/health` suffit à comprendre pourquoi
    // un e-mail n'arrive pas (domaine inexistant, fournisseur qui refuse…).
    mail: {
      configured: mail.configured,
      provider: mail.provider,
      from: mail.from,
      fromValid: mail.fromValid ?? null,
      fallbackFrom: mail.fallbackFrom ?? null,
      fallbackUsed: mail.fallbackUsed ?? null,
      // Relais maison (HTTPS) : le seul canal qui fonctionne sur une offre
      // gratuite, qui coupe les ports SMTP 25/465/587.
      relayConfigured: mail.relayConfigured ?? false,
      brevoConfigured: mail.brevoConfigured ?? false,
      // `null` = aucune URL, `false` = URL illisible (adresse e-mail collée par
      // erreur, lien tronqué) : le diagnostic se fait sans ouvrir la console.
      relayUrlValid: (() => {
        if (!mail.relayUrl) return null;
        try { return new URL(mail.relayUrl).protocol === 'https:'; } catch { return false; }
      })(),
      relayHost: (() => {
        try { return mail.relayUrl ? new URL(mail.relayUrl).host : null; } catch { return null; }
      })(),
      // Domaine d'expédition : existe-t-il dans le DNS, et Resend l'a-t-il vérifié ?
      senderDomain: sender?.domain ?? null,
      senderDomainExists: sender?.exists ?? null,
      senderVerified: sender?.verified ?? null,
      senderProviderStatus: sender?.providerStatus ?? null,
      senderFallbackDomain: sender?.fallbackDomain ?? null,
      pending: mail.counts.pending,
      failed: mail.counts.failed,
      sent: mail.counts.sent,
      lastSentAt: mail.lastSentAt,
      lastErrorAt: mail.lastError?.at ?? null,
      lastError: mail.lastError?.message ?? null,
      advice: explainMailError(mail.lastError?.message ?? '') || senderAdvice(sender),
    },
    /*
     * Paiement en ligne : uniquement des indicateurs (jamais de clé, de solde
     * ni de montant d'élève). Permet de vérifier depuis un simple navigateur
     * que la clé est acceptée et que le webhook signé arrive bien.
     */
    payments: (() => {
      try {
        const config = monerailsConfig();
        const stored = getSetting('payments', {}) || {};
        return {
          provider: 'monerails',
          configured: Boolean(config.apiKey),
          mode: config.apiKey ? (config.apiKey.startsWith('mr_live_') ? 'live' : 'test') : null,
          webhookConfigured: Boolean(config.webhookSecret),
          lastCheck: stored.lastCheck
            ? { ok: Boolean(stored.lastCheck.ok), at: stored.lastCheck.at, latencyMs: stored.lastCheck.latencyMs ?? null, error: stored.lastCheck.error ?? null }
            : null,
          lastSelfTest: stored.lastSelfTest ? { at: stored.lastSelfTest.at, reference: stored.lastSelfTest.reference } : null,
          lastSelfTestEvent: stored.lastSelfTestEvent
            ? { at: stored.lastSelfTestEvent.at, type: stored.lastSelfTestEvent.type, paid: Boolean(stored.lastSelfTestEvent.paid) }
            : null,
          // Un webhook refusé explique un paiement qui n'a pas soldé la facture.
          lastWebhookError: stored.lastWebhookError
            ? {
              at: stored.lastWebhookError.at, reason: stored.lastWebhookError.reason,
              t: stored.lastWebhookError.t ?? null, length: stored.lastWebhookError.length ?? null,
            }
            : null,
        };
      } catch (error) {
        return { error: String(error?.message ?? error).slice(0, 160) };
      }
    })(),
    boot: bootInfo(),
  };
  healthCache = { at: Date.now(), body };
  const relayProbe = withRelay ? await relayProbeFor(req.query.url, mail.relayUrl) : undefined;
  res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=10');
  res.json({ ...body, ...(relayProbe ? { relayProbe } : {}), time: new Date().toISOString() });
});

/** État des intégrations (Supabase, e-mail, persistance) — réservé à l'équipe. */
app.get('/api/integrations/status', requireAuth, (req, res) => {
  if (!['owner', 'manager'].includes(req.user.platformRole)) return res.status(403).json({ error: 'Diagnostic réservé à la plateforme.' });
  const isPlatformStaff = Boolean(req.user.platformRole);
  res.json({
    supabase: supabaseStatus(),
    mail: mailerStatus(),
    persistence: persistenceStatus(),
    sms: {
      configured: Boolean((process.env.SMS_API_URL || '').trim()),
    },
    runtime: {
      platform: process.env.VERCEL ? 'vercel' : 'node',
      region: process.env.VERCEL_REGION ?? null,
      url: publicAppUrl(),
    },
    canManage: ['owner', 'manager'].includes(req.user.platformRole) || isPlatformStaff === false,
    boot: bootInfo(),
  });
});

/**
 * Auto-test public : vérifie que le chemin d'authentification fonctionne sur
 * cette instance (base lisible, empreinte de mot de passe valide, jeton
 * signable et vérifiable). Ne renvoie aucune donnée personnelle.
 */
app.get('/api/diagnostics', requireAuth, (req, res) => {
  if (!['owner', 'manager'].includes(req.user.platformRole)) return res.status(403).json({ error: 'Diagnostic réservé à la plateforme.' });
  const checks = {};
  let ok = true;
  const run = (name, fn) => {
    try { checks[name] = fn(); } catch (error) {
      ok = false;
      checks[name] = `ERREUR: ${error?.message ?? error}`;
    }
  };

  run('db', () => dbGet('SELECT COUNT(*) AS c FROM users').c);
  /*
   * Les deux contrôles « mot de passe de démonstration » sont **indicatifs**.
   * En production, les comptes réels n'utilisent évidemment pas demo1234 : les
   * compter comme des échecs faisait répondre 500 à cet endpoint alors que la
   * base et l'authentification allaient très bien, ce qui faisait croire à une
   * panne. Seuls db / hashRoundtrip / sessionToken décident du statut.
   */
  const diagPassword = process.env.DIAG_PASSWORD;
  const compteDemo = (role, libelle) => {
    const row = dbGet('SELECT password_hash FROM users WHERE role = ? LIMIT 1', role);
    if (!row) return `aucun compte ${libelle}`;
    if (diagPassword) return verifyPassword(diagPassword, row.password_hash);
    return verifyPassword('demo1234', row.password_hash) ? 'demo1234 actif' : 'compte réel (aucun mot de passe de démonstration)';
  };
  run('adminDemoPassword', () => compteDemo('admin', 'direction'));
  run('teacherDemoPassword', () => compteDemo('teacher', 'enseignant'));
  run('hashRoundtrip', () => verifyPassword('mot-de-passe-test', hashPassword('mot-de-passe-test')));
  run('sessionToken', () => {
    const row = dbGet("SELECT id FROM users WHERE role = 'admin' LIMIT 1");
    if (!row) return 'aucun compte direction';
    const { token } = createSession(row.id);
    // En mode « stateful » le jeton est un identifiant aléatoire (pas de point) ;
    // en mode « stateless » c'est un jeton signé « corps.signature ». Les deux
    // sont valides : comparer sa longueur suffit à prouver que la session
    // s'ouvre vraiment (c'est l'écriture en base qui échouait auparavant).
    if (typeof token !== 'string' || token.length < 16) return 'jeton invalide';
    return token.includes('.') ? token.split('.')[1].length : token.length;
  });

  if ([checks.db, checks.hashRoundtrip, checks.sessionToken]
    .some((value) => typeof value === 'string' || value === false)) ok = false;

  res.status(ok ? 200 : 500).json({
    ok,
    routing: {
      url: req.url,
      originalUrl: req.originalUrl,
      query: req.query,
    },
    runtime: {
      node: process.version,
      platform: process.env.VERCEL ? 'vercel' : 'node',
      region: process.env.VERCEL_REGION ?? null,
      sessionMode: process.env.SESSION_MODE ?? 'stateful',
      dbFile: process.env.DB_FILE ?? '(defaut)',
      hasSecret: Boolean(process.env.SESSION_SECRET),
    },
    checks,
    requests: recentRequests.slice(0, 15),
  });
});

/**
 * Page de test auto-exécutée (HTML brut, hors SPA) : rejoue depuis un vrai
 * navigateur un POST technique puis un POST de connexion, et affiche
 * l'intégralité de la réponse (statut, en-têtes, corps). Sert à diagnostiquer
 * un incident réseau ou serverless en production.
 */
/** Le navigateur signale ici les réponses anormales (statut et message),
 *  ce qui permet de diagnostiquer un incident en production. */
/**
 * Diagnostic d'un espace connecté (`GET /api/diagnostics/self`).
 *
 * Répond à une seule question : pourquoi un écran reste-t-il vide ? On y voit
 * le rôle réel du compte, l'établissement rattaché, la présence des tables et
 * colonnes attendues, les modules actifs et les compteurs. Aucune donnée
 * personnelle d'élève n'y figure.
 */
app.get('/api/diagnostics/self', requireAuth, (req, res) => {
  const user = req.user;
  const tenantId = user.tenantId ?? user.schoolId ?? null;
  const safe = (fn) => { try { return fn(); } catch (error) { return `ERREUR: ${error?.message ?? error}`; } };
  const tables = safe(() => rawDb.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
  ).all().map((row) => row.name)) || [];
  const columnsOf = (table) => safe(() => rawDb.prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name)) || [];
  const count = (sql, ...params) => safe(() => dbGet(sql, ...params)?.n ?? 0);
  const tenant = tenantId ? safe(() => dbGet('SELECT id, name, plan, owner_id FROM tenants WHERE id = ?', tenantId)) : null;
  const expected = ['canteen_menus', 'canteen_subscriptions', 'canteen_servings'];

  res.json({
    build: (process.env.RENDER_GIT_COMMIT || process.env.VERCEL_GIT_COMMIT_SHA || '').slice(0, 7) || persistenceStatus()?.mode || null,
    user: {
      id: user.id, email: user.email, role: user.role,
      staffRole: user.staffRole ?? null, platformRole: user.platformRole ?? null,
      tenantId, status: user.status ?? 'actif',
    },
    tenant: tenant ?? null,
    schema: {
      usersColumns: columnsOf('users'),
      hasStaffRole: columnsOf('users').includes('staff_role'),
      canteenTables: expected.filter((table) => tables.includes(table)),
      missingTables: expected.filter((table) => !tables.includes(table)),
    },
    counts: {
      usersInTenant: count('SELECT COUNT(*) AS n FROM users WHERE tenant_id = ? AND deleted_at IS NULL', tenantId),
      adminsInTenant: count("SELECT COUNT(*) AS n FROM users WHERE tenant_id = ? AND role = 'admin' AND deleted_at IS NULL", tenantId),
      staffInTenant: count("SELECT COUNT(*) AS n FROM users WHERE tenant_id = ? AND role = 'staff' AND deleted_at IS NULL", tenantId),
      students: count('SELECT COUNT(*) AS n FROM students WHERE school_id = ?', tenantId),
      canteenMenus: count('SELECT COUNT(*) AS n FROM canteen_menus WHERE school_id = ?', tenantId),
      canteenSubscriptions: count('SELECT COUNT(*) AS n FROM canteen_subscriptions WHERE school_id = ?', tenantId),
    },
    modules: tenant ? safe(() => modulesForTenant(tenant)) : null,
    // Canal e-mail : dit si un identifiant peut réellement partir par mail, et
    // sinon comment le transmettre (WhatsApp, remise en main propre).
    mail: safe(() => mailDeliverySummary()),
    persistence: persistenceStatus(),
  });
});

app.get('/api/diagnostics/report', (req, res) => {
  const { path: apiPath, method, status, detail } = req.query;
  requestLoggerReport({
    kind: 'client-report',
    path: String(apiPath ?? '').slice(0, 120),
    method: String(method ?? '').slice(0, 10),
    status: Number(status) || 0,
    detail: String(detail ?? '').slice(0, 300),
  });
  res.json({ ok: true });
});

/** Écho technique : permet de vérifier depuis un navigateur que le POST et le
 *  corps JSON arrivent bien à la fonction serverless. */
app.post('/api/diagnostics/echo', (req, res) => {
  res.json({
    ok: true,
    method: req.method,
    contentType: req.headers['content-type'] ?? null,
    bodyParsed: Boolean(req.body && Object.keys(req.body).length),
    bodyKeys: Object.keys(req.body ?? {}),
    at: new Date().toISOString(),
  });
});

app.use('/api/auth', authRoutes);
app.use('/api/cron', attendanceCronRoutes);
app.use('/api/student-portal', studentPortalRoutes);
// Les liens e-mail contiennent un jeton aléatoire hashé en base et expirent;
// ils ne passent pas par le middleware de session. Toutes les autres routes
// de la boutique vérifient le compte acheteur ou la direction.
app.use('/api/resource-shop/email-download', resourceShopEmailRouter);
app.use('/api/resource-shop', resourceShopRoutes);

app.use('/api/dashboard', requireAuth, schoolGate, tenantGate, dashboardRoutes);
app.use('/api/students', requireAuth, schoolGate, tenantGate, studentRoutes);
app.use('/api/parents', requireAuth, schoolGate, tenantGate, parentRoutes);
app.use('/api/classes', requireAuth, schoolGate, tenantGate, classRoutes);
app.use('/api/teachers', requireAuth, schoolGate, tenantGate, teacherRoutes);
app.use('/api/admissions', requireAuth, schoolGate, tenantGate, admissionRoutes);
app.use('/api/payments', requireAuth, schoolGate, tenantGate, moduleGate('paiements'), paymentRoutes);
app.use('/api/finance', requireAuth, schoolGate, tenantGate, moduleGate('paiements'), financeRoutes);
app.use('/api/courses', requireAuth, schoolGate, tenantGate, moduleGate('cours_en_ligne'), courseRoutes);
app.use('/api/announcements', requireAuth, schoolGate, tenantGate, moduleGate('communication'), announcementRoutes);
app.use('/api/grades', requireAuth, schoolGate, tenantGate, moduleGate('notes'), gradeRoutes);
app.use('/api/report-signatures', requireAuth, schoolGate, tenantGate, moduleGate('notes'), reportSignatureRoutes);
app.use('/api/subjects', requireAuth, schoolGate, tenantGate, moduleGate('notes'), subjectRoutes);
app.use('/api/residences', requireAuth, schoolGate, tenantGate, moduleGate('residences'), residenceRoutes);
app.use('/api/meta', requireAuth, schoolGate, tenantGate, metaRoutes);
app.use('/api/faculties', requireAuth, schoolGate, tenantGate, moduleGate('universite'), facultiesRouter);
app.use('/api/programs', requireAuth, schoolGate, tenantGate, moduleGate('universite'), programsRouter);
app.use('/api/course-units', requireAuth, schoolGate, tenantGate, moduleGate('universite'), unitsRouter);
app.use('/api/schedules', requireAuth, schoolGate, tenantGate, moduleGate('emploi_du_temps'), scheduleRoutes);
app.use('/api/library', requireAuth, schoolGate, tenantGate, moduleGate('bibliotheque'), libraryRoutes);
app.use('/api/attendance', requireAuth, schoolGate, tenantGate, moduleGate('presences'), attendanceRoutes);
app.use('/api/cards', requireAuth, schoolGate, tenantGate, moduleGate('presences'), cardRoutes);
app.use('/api/analytics', requireAuth, schoolGate, tenantGate, moduleGate('analytique'), analyticsRoutes);
app.use('/api/search', requireAuth, schoolGate, tenantGate, searchRoutes);
app.use('/api/export', requireAuth, schoolGate, tenantGate, moduleGate('analytique'), dataRoutes);
// Modules activés pour l'école (masquage des entrées coupées côté interface)
app.use('/api/modules', requireAuth, schoolGate, tenantGate, moduleRoutes);
// Journal d'audit de l'école (direction)
app.use('/api/audit', requireAuth, schoolGate, tenantGate, auditRouter);
// Support vu depuis l'école (tickets rattachés à l'établissement)
app.use('/api/support', requireAuth, schoolGate, tenantGate, supportRoutes);
// Messagerie école ↔ familles (support, scolarité, sécurité, santé, paiement)
app.use('/api/messages', requireAuth, schoolGate, tenantGate, moduleGate('communication'), messageRoutes);
// Équipe : la direction crée les comptes du personnel et attribue les rôles.
app.use('/api/team', requireAuth, schoolGate, tenantGate, teamRoutes);
// Cantine : menus, abonnements et repas servis.
app.use('/api/canteen', requireAuth, schoolGate, tenantGate, moduleGate('cantine'), canteenRoutes);

/* ------------------- Plateforme, équipe, facturation ------------------- */
// Authentification facultative : la plateforme contient des routes publiques
// (catalogue, inscription d'un établissement) et des routes réservées à l'équipe.
app.use('/api/platform', (req, res, next) => {
  const user = userFromRequest(req);
  if (user?.mustChangePassword) {
    return res.status(403).json({
      error: 'Votre mot de passe provisoire doit être remplacé avant d’accéder à l’application.',
      code: 'MUST_CHANGE_PASSWORD',
    });
  }
  if (user) req.user = user;
  next();
}, platformRoutes);
// Annuaire public : lecture libre (familles), demandes d'inscription.
app.use('/api/public/national-exams', publicNationalExamRouter);
// API partenaires (clé d'accès, accord écrit, journal des appels).
app.use('/api/partner/national-exams', partnerNationalExamRouter);
app.use('/api/public', publicDirectoryRoutes);
// Espace ministère : périmètre pays ou ministère, lu en base (pas de gate d'établissement).
app.use('/api/ministry', requireAuth, ministryRoutes);
// Fiche de l'établissement côté direction (annuaire public, coordonnées)
app.use('/api/school', requireAuth, schoolGate, tenantGate, schoolProfileRoutes);
// Plusieurs établissements sur un même compte : gérer, ajouter, changer d'établissement.
app.use('/api/schools', requireAuth, schoolGate, schoolsRoutes);
app.use('/api/national-exams', requireAuth, nationalExamRouter);
app.use('/api/notifications', requireAuth, schoolGate, tenantGate, moduleGate('communication'), notificationRoutes);
// Alertes hors application : abonnement de l'appareil de la personne connectée.
app.use('/api/push', requireAuth, pushRoutes);
app.use('/api/newsletter', newsletterRoutes);
// Témoignages : dépôt public, publication seulement après validation de la super-administration.
app.use('/api/testimonials', testimonialRoutes);
app.use('/api/verify', verifyRoutes);
app.use('/api/learning/tutor', requireAuth, schoolGate, tenantGate, moduleGate('cours_en_ligne'), requireTenantFeature('assistant_pedagogique'), tutorRoutes);
// Dictionnaire : ouvert seulement si la super-administration l'autorise pour l'établissement.
app.use('/api/dictionary', requireAuth, schoolGate, tenantGate, dictionaryRoutes);
// Calendrier : pays (super-administration) puis établissement (lecture pour l'équipe et les familles).
app.use('/api/calendar/countries', requireAuth, calendarCountryRouter);
app.use('/api/calendar', requireAuth, schoolGate, tenantGate, calendarRouter);
app.use('/api/staff-cards', requireAuth, staffCardsRouter);
app.use('/api/ai', aiRoutes);
// Contenu du site public : lecture libre, écriture réservée à l'équipe plateforme.
app.use('/api/platform/content', contentAdminRoutes);
app.use('/api/content', contentRoutes);

app.get('/api/activity', requireAuth, schoolGate, tenantGate, (req, res) => {
  res.json({ items: recentActivity(12, req.user, enabledModuleCodesForUser(req.user)) });
});

app.use('/api', (req, res) => {
  res.status(404).json({
    error: 'Endpoint introuvable.',
    receivedUrl: req.url,
    originalUrl: req.originalUrl,
    expressPath: req.path,
  });
});

/* --------------------------- Frontend -------------------------- */

// Manifeste d'installation : icône = logo validé de la plateforme (voir server/pwaManifest.js).
app.get('/manifest.webmanifest', (_req, res) => {
  res.setHeader('Cache-Control', 'no-cache');
  res.type('application/manifest+json').send(JSON.stringify(installManifest()));
});

// Icône iPhone / iPad (« Sur l'écran d'accueil ») : Safari ignore le manifeste et lit
// ce fichier. Il suit le logo plateforme validé, en PNG. Sans logo PNG, on laisse
// servir l'icône par défaut du dossier public.
app.get('/apple-touch-icon.png', (_req, res, next) => {
  const logo = platformLogoImage();
  if (!logo || logo.type !== 'image/png') return next();
  res.setHeader('Cache-Control', 'no-cache');
  res.type('image/png').send(logo.buffer);
});

if (fs.existsSync(DIST_DIR)) {
  app.use(express.static(DIST_DIR, {
    setHeaders(res, filePath) {
      if (filePath.endsWith('index.html')) res.setHeader('Cache-Control', 'no-cache');
      else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      }
    },
  }));

  app.get('*', (req, res) => {
    res.sendFile(path.join(DIST_DIR, 'index.html'));
  });
} else {
  app.get('*', (req, res) => {
    res.status(503).type('html').send(
      `<main style="font-family:system-ui;padding:3rem;max-width:40rem;margin:auto">
         <h1>School Net Academy</h1>
         <p>L'interface n'est pas encore compilée. Lancez <code>npm run build</code> puis redémarrez le serveur.</p>
       </main>`,
    );
  });
}

/* ------------------------- Erreurs ----------------------------- */

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const status = err.status || 500;
  if (status >= 500) console.error(err);
  res.locals.errorMessage = err.message;
  res.status(status).json({
    error: err.type === 'entity.too.large' ? 'Le fichier ou la demande est trop volumineux. Réduisez sa taille puis réessayez.'
      : status >= 500 ? 'Une erreur interne est survenue. Réessayez.' : err.message,
    details: err.details?.map?.((d) => ({ path: d.path?.join('.'), message: d.message })),
    // Code lisible par l'interface (ex. COMPTE_INCONNU → proposer la création).
    code: err.details?.code ?? err.code ?? null,
    hint: err.details?.hint ?? null,
  });
});

export { app, PORT };

export default app;
