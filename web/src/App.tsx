import { Suspense, lazy, useEffect } from 'react';
import type { ReactNode } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from './lib/auth';
import { hasStaffModule, hasStaffPermission } from './lib/staff-permissions';
import { get } from './lib/api';
import { useLanguage, translate } from './lib/language';
import { shouldCountPublicView } from './lib/page-view-scope.mjs';
import { supabaseRecoveryRedirect } from './lib/supabase-recovery.mjs';
import { AppShell } from './components/layout';
import { StaticI18nAttributes } from './components/static-i18n-attributes';
import { ErrorBoundary } from './components/error-boundary';
import { Logo } from './components/logo';
import { InstallInvite } from './components/install-invite';
import { PageSkeleton } from './components/ui';
import { Landing } from './pages/Landing';
import { Login } from './pages/Login';
import { StaticText } from './components/static-text';


const Dashboard = lazy(() => import('./pages/Dashboard').then((module) => ({ default: module.Dashboard })));
const StudentPortal = lazy(() => import('./pages/StudentPortal').then((module) => ({ default: module.StudentPortal })));
const StudentActivation = lazy(() => import('./pages/StudentPortal').then((module) => ({ default: module.StudentActivation })));
const ResourceShop = lazy(() => import('./pages/ResourceShop').then((module) => ({ default: module.ResourceShop })));
const Reports = lazy(() => import('./pages/Reports').then((module) => ({ default: module.Reports })));
const Students = lazy(() => import('./pages/Students').then((module) => ({ default: module.Students })));
const Classes = lazy(() => import('./pages/Classes').then((module) => ({ default: module.Classes })));
const Teachers = lazy(() => import('./pages/Teachers').then((module) => ({ default: module.Teachers })));
const Admissions = lazy(() => import('./pages/Admissions').then((module) => ({ default: module.Admissions })));
const Payments = lazy(() => import('./pages/Payments').then((module) => ({ default: module.Payments })));
const Finance = lazy(() => import('./pages/finance/Finance').then((module) => ({ default: module.Finance })));
const Courses = lazy(() => import('./pages/Courses').then((module) => ({ default: module.Courses })));
const MinistryPortal = lazy(() => import('./pages/Ministry').then((module) => ({ default: module.MinistryPortal })));
const Learning = lazy(() => import('./pages/Learning').then((module) => ({ default: module.Learning })));
const TutorPage = lazy(() => import('./pages/TutorPage').then((module) => ({ default: module.TutorPage })));
const DictionaryPage = lazy(() => import('./pages/Dictionary').then((module) => ({ default: module.DictionaryPage })));
const CalendarPage = lazy(() => import('./pages/CalendarPage').then((module) => ({ default: module.CalendarPage })));
const Announcements = lazy(() => import('./pages/Announcements').then((module) => ({ default: module.Announcements })));
const Support = lazy(() => import('./pages/Support').then((module) => ({ default: module.Support })));
const Messages = lazy(() => import('./pages/Messages').then((module) => ({ default: module.Messages })));
const Results = lazy(() => import('./pages/Results').then((module) => ({ default: module.Results })));
const Settings = lazy(() => import('./pages/Settings').then((module) => ({ default: module.Settings })));
const Residences = lazy(() => import('./pages/Residences').then((module) => ({ default: module.Residences })));
const Faculties = lazy(() => import('./pages/Faculties').then((module) => ({ default: module.Faculties })));
const Programs = lazy(() => import('./pages/Programs').then((module) => ({ default: module.Programs })));
const Units = lazy(() => import('./pages/Units').then((module) => ({ default: module.Units })));
const Timetable = lazy(() => import('./pages/Timetable').then((module) => ({ default: module.Timetable })));
const LibraryPage = lazy(() => import('./pages/Library').then((module) => ({ default: module.Library })));
const Attendance = lazy(() => import('./pages/Attendance').then((module) => ({ default: module.Attendance })));
const TeamAttendance = lazy(() => import('./pages/TeamAttendance').then((module) => ({ default: module.TeamAttendance })));
const Cards = lazy(() => import('./pages/Cards').then((module) => ({ default: module.Cards })));
const NotFound = lazy(() => import('./pages/NotFound').then((module) => ({ default: module.NotFound })));
const Signup = lazy(() => import('./pages/Signup').then((module) => ({ default: module.Signup })));
const Demo = lazy(() => import('./pages/Demo').then((module) => ({ default: module.Demo })));
const PaymentReturn = lazy(() => import('./pages/PaymentReturn').then((module) => ({ default: module.PaymentReturn })));
const Billing = lazy(() => import('./pages/Billing').then((module) => ({ default: module.Billing })));
const Platform = lazy(() => import('./pages/Platform').then((module) => ({ default: module.Platform })));
const ForgotPassword = lazy(() => import('./pages/Password').then((module) => ({ default: module.ForgotPassword })));
const ResetPassword = lazy(() => import('./pages/Password').then((module) => ({ default: module.ResetPassword })));
const ForcedPasswordChange = lazy(() => import('./pages/Password').then((module) => ({ default: module.ForcedPasswordChange })));
const Invitation = lazy(() => import('./pages/Invitation').then((module) => ({ default: module.Invitation })));
const Unsubscribe = lazy(() => import('./pages/Legal').then((module) => ({ default: module.Unsubscribe })));
const Terms = lazy(() => import('./pages/Legal').then((module) => ({ default: module.Terms })));
const Privacy = lazy(() => import('./pages/Legal').then((module) => ({ default: module.Privacy })));
const VerifyCard = lazy(() => import('./pages/VerifyCard').then((module) => ({ default: module.VerifyCard })));
const VerifyTeacherCard = lazy(() => import('./pages/VerifyTeacherCard').then((module) => ({ default: module.VerifyTeacherCard })));
const VerifyReceipt = lazy(() => import('./pages/VerifyReceipt').then((module) => ({ default: module.VerifyReceipt })));
const Team = lazy(() => import('./pages/Team').then((module) => ({ default: module.Team })));
const Parents = lazy(() => import('./pages/Parents').then((module) => ({ default: module.Parents })));
const Schools = lazy(() => import('./pages/Schools').then((module) => ({ default: module.Schools })));
const Canteen = lazy(() => import('./pages/Canteen').then((module) => ({ default: module.Canteen })));
const SchoolNationalExams = lazy(() => import('./pages/SchoolNationalExams').then((module) => ({ default: module.SchoolNationalExams })));
const SchoolMinistry = lazy(() => import('./pages/SchoolMinistry').then((module) => ({ default: module.SchoolMinistry })));
const NationalExams = lazy(() => import('./pages/NationalExams').then((module) => ({ default: module.NationalExams })));
const Directory = lazy(() => import('./pages/Directory').then((module) => ({ default: module.Directory })));
const SchoolProfile = lazy(() => import('./pages/Directory').then((module) => ({ default: module.SchoolProfile })));
const AdmissionTracking = lazy(() => import('./pages/Directory').then((module) => ({ default: module.AdmissionTracking })));
const JoinSchool = lazy(() => import('./pages/JoinSchool').then((module) => ({ default: module.JoinSchool })));

function Splash() {
  return (
    <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', background: 'var(--canvas)' }}>
      <div className="stack gap-16" style={{ alignItems: 'center' }}>
        <div className="row gap-10">
          <Logo />
        </div>
        <span className="spinner" style={{ color: 'var(--primary)', width: 22, height: 22 }} />
        <span className="small muted">{<StaticText source={"Chargement de votre espace…"} />}</span>
      </div>
    </div>
  );
}

let lastPageViewLocationKey: string | null = null;

/** Counts public content views only; platform staff are filtered in memory. */
function PageViewTracker() {
  const { key, pathname } = useLocation();
  const { user, loading } = useAuth();
  useEffect(() => {
    if (window.self !== window.top || !shouldCountPublicView(pathname, user, loading)) return;
    const locationKey = key || 'default';
    if (lastPageViewLocationKey === locationKey) return;
    lastPageViewLocationKey = locationKey;
    void fetch('/api/page-views', {
      method: 'POST',
      credentials: 'omit',
      keepalive: true,
      referrerPolicy: 'no-referrer',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    }).catch(() => undefined);
  }, [key, pathname, loading, user?.platformRole]);
  return null;
}

const TITLES: Record<string, string> = {
  '/': 'School Net Academy — Gestion scolaire',
  '/connexion': 'Connexion',
  '/app': 'Tableau de bord',
  '/app/rapports': 'Rapports & analyses',
  '/app/eleves': 'Élèves',
  '/app/mes-enfants': 'Mes enfants',
  '/app/classes': 'Classes',
  '/app/enseignants': 'Enseignants',
  '/app/equipe': 'Équipe & accès',
  '/app/parents': 'Parents & familles',
  '/app/etablissements': 'Établissements',
  '/app/cantine': 'Cantine',
  '/app/presences': 'Présences',
  '/app/presences-equipe': 'Présences du personnel',
  '/app/facultes': 'Facultés',
  '/app/residences': 'Résidences',
  '/app/filieres': 'Filières',
  '/app/unites': "Unités d'enseignement",
  '/app/emploi-du-temps': 'Emploi du temps',
  '/app/bibliotheque': 'Bibliothèque',
  '/app/inscriptions': 'Inscriptions',
  '/app/paiements': 'Paiements',
  '/app/resultats': 'Résultats',
  '/app/examens-nationaux': 'Examens nationaux',
  '/app/cours': 'Cours en ligne',
  '/app/ressources': 'Boutique de ressources pédagogiques',
  '/app/apprendre': 'Apprendre à la maison',
  '/app/tuteur': 'Assistant pédagogique',
  '/app/annonces': 'Annonces',
  '/app/messages': 'Messagerie',
  '/app/assistance': 'Assistance',
  '/app/parametres': 'Paramètres',
  '/app/abonnement': 'Abonnement',
  '/inscription': 'Créer mon établissement',
  '/demo': 'Démonstration',
  '/rejoindre': 'Rejoindre mon établissement',
  '/ecoles': 'Écoles & universités',
  '/examens': 'Examens nationaux',
  '/mot-de-passe-oublie': 'Mot de passe oublié',
  '/reinitialiser': 'Nouveau mot de passe',
  '/changer-mot-de-passe': 'Nouveau mot de passe',
  '/invitation': 'Lien d’accès',
  '/desabonnement': 'Désabonnement',
  '/conditions': "Conditions d'utilisation",
  '/confidentialite': 'Politique de confidentialité',
  '/plateforme': 'Super administration',
};

/** Met à jour le titre de l'onglet selon la page courante. */
function RouteTitle() {
  const { pathname } = useLocation();
  const language = useLanguage();
  useEffect(() => {
    const label = TITLES[pathname]
      ?? (pathname.startsWith('/verifier/recu/') ? 'Vérification de reçu' : null)
      ?? (pathname.startsWith('/verifier/enseignant/') ? 'Vérification de carte enseignant' : null)
      ?? (pathname.startsWith('/verifier/') ? 'Vérification de carte' : null)
      ?? (/^\/ecoles\/[^/]+$/.test(pathname) ? 'Fiche établissement' : null)
      ?? (/^\/dossier\/[^/]+$/.test(pathname) ? 'Suivi de mon dossier' : null);
    document.title = label ? (pathname === '/' ? label : `${translate(language, label)} · School Net Academy`) : `${translate(language, 'Page introuvable')} · School Net Academy`;
  }, [pathname, language]);
  return null;
}

const page = (element: ReactNode) => <Suspense fallback={<PageSkeleton />}>{element}</Suspense>;

/**
 * Accueil du personnel : son propre tableau de bord (domaines du rôle, vie de
 * l'école, annonces). Il n'est plus renvoyé d'office vers un écran métier.
 */
function StaffLanding() {
  // Le personnel dispose maintenant de son propre tableau de bord (ses
  // domaines, la vie de l'école, les annonces). On ne le renvoie plus
  // directement vers un écran métier : il choisit depuis son accueil, et
  // l'accès direct reste possible depuis le menu.
  return <Dashboard />;
}

function RequireAuth({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) return <Splash />;
  if (!user) {
    const requestedPath = `${location.pathname}${location.search}${location.hash}`;
    return <Navigate to={`/connexion?next=${encodeURIComponent(requestedPath)}`} replace />;
  }
  if (user.mustChangePassword) return <Navigate to="/changer-mot-de-passe" replace />;
  if (user.role === 'student') return <Navigate to="/espace-etudiant" replace />;
  return <>{children}</>;
}

/** L'accès provisoire n'ouvre que l'écran de remplacement du mot de passe. */
function PasswordChangeGate({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  if (loading) return <Splash />;
  if (!user) return <Navigate to="/connexion" replace />;
  if (!user.mustChangePassword) return <Navigate to="/app" replace />;
  return <>{children}</>;
}

/** Redirige vers l'espace d'abonnement dès que l'essai est terminé ou l'accès bloqué. */
function AccessGate({ children }: { children: ReactNode }) {
  const { user, logout } = useAuth();
  const language = useLanguage();
  const { pathname } = useLocation();
  const blocked = Boolean(user?.access?.blocked);
  const allowed = pathname === '/app/abonnement' || pathname === '/app/parametres';
  if (blocked && !allowed) {
    // La direction peut renouveler depuis l'espace d'abonnement. L'équipe, elle,
    // ne peut pas payer : on lui affiche l'état réel au lieu d'une page d'abonnement inaccessible.
    if (user?.role === 'admin') return <Navigate to="/app/abonnement" replace />;
    return (
      <div className="page access-blocked-page" role="alert">
        <div className="callout warning stack gap-12">
          <strong>{translate(language, 'Abonnement requis')}</strong>
          <p>{translate(language, 'L’accès de l’équipe est suspendu jusqu’au renouvellement de l’abonnement. Les familles gardent leur espace.')}</p>
          <div>
            <button type="button" className="btn btn-secondary" onClick={() => { void logout(); }}>{translate(language, 'Se déconnecter')}</button>
          </div>
        </div>
      </div>
    );
  }
  return <>{children}</>;
}

function PlatformGate({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  if (loading) return <Splash />;
  if (!user) return <Navigate to="/connexion" replace />;
  if (user.mustChangePassword) return <Navigate to="/changer-mot-de-passe" replace />;
  if (!user.platformRole) return <Navigate to="/app" replace />;
  return <>{children}</>;
}

/** Un compte ministère n'a pas d'établissement : il est renvoyé vers son espace, jamais vers la coquille école. */
function NotMinistry({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  if (user?.ministryId) return <Navigate to="/ministere" replace />;
  return <>{children}</>;
}

/** Espace ministère : réservé aux comptes rattachés à un ministère (le serveur contrôle le périmètre). */
function MinistryGate({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  if (loading) return <Splash />;
  if (!user) return <Navigate to="/connexion" replace />;
  if (user.mustChangePassword) return <Navigate to="/changer-mot-de-passe" replace />;
  if (!user.ministryId) return <Navigate to="/app" replace />;
  return <>{children}</>;
}

function RoleGate({ roles, module, service, permission, blockPlatform, children }: { roles: string[]; module?: string; service?: string; permission?: string; blockPlatform?: boolean; children: ReactNode }) {
  const { user } = useAuth();
  const tenantId = user?.tenantId ?? user?.tenant?.id ?? null;
  const modulesQuery = useQuery({
    queryKey: ['tenant-modules', tenantId],
    queryFn: () => get<{ enabled: string[] }>('/modules'),
    enabled: Boolean(tenantId && service),
    staleTime: 30_000,
  });
  if (!user) return null;
  // Un agent de la plateforme n'a pas d'abonnement à souscrire : on le renvoie
  // vers son espace de super administration plutôt que vers la page d'achat.
  if (blockPlatform && user.platformRole) return <Navigate to="/plateforme" replace />;
  if (!roles.includes(user.role)) return <Navigate to="/app" replace />;
  // Un membre du personnel n'ouvre que les pages de son domaine.
  if ((user.role === 'staff' || user.role === 'teacher') && module && !hasStaffModule(user, module)) {
    return <Navigate to="/app" replace />;
  }
  if (permission && !hasStaffPermission(user, permission)) {
    return <Navigate to="/app" replace />;
  }
  // Ne pas rendre brièvement un écran de service pendant que son statut charge.
  if (service && service !== 'boutique_ressources' && tenantId && modulesQuery.isLoading) {
    return <Splash />;
  }
  // La route de boutique reste accessible pour les achats antérieurs; le serveur
  // bloque le catalogue et les nouveaux achats si le service est désactivé.
  if (service && service !== 'boutique_ressources' && tenantId
      && !modulesQuery.data?.enabled.includes(service)) {
    return <Navigate to="/app" replace />;
  }
  return <>{children}</>;
}

export function App() {
  // Recalcule aussi les dates des pages ouvertes lors d'un changement de langue.
  useLanguage();
  const location = useLocation();
  const recoveryRedirect = supabaseRecoveryRedirect(location);
  if (recoveryRedirect) return <Navigate to={recoveryRedirect} replace />;

  return (
    <ErrorBoundary>
      <StaticI18nAttributes />
      <PageViewTracker />
      <RouteTitle />
      <Routes>
      <Route path="/" element={<Landing />} />
      <Route path="/connexion" element={<Login />} />
      <Route path="/inscription" element={page(<Signup />)} />
      <Route path="/demo" element={page(<Demo />)} />
      <Route path="/rejoindre" element={page(<JoinSchool />)} />
      <Route path="/paiement/succes" element={page(<PaymentReturn />)} />
      <Route path="/paiement/annule" element={page(<PaymentReturn cancelled />)} />
      <Route path="/mot-de-passe-oublie" element={page(<ForgotPassword />)} />
      <Route path="/reinitialiser" element={page(<ResetPassword />)} />
      <Route path="/changer-mot-de-passe" element={<PasswordChangeGate>{page(<ForcedPasswordChange />)}</PasswordChangeGate>} />
      <Route path="/invitation" element={page(<Invitation />)} />
      <Route path="/activation-etudiant" element={page(<StudentActivation />)} />
      <Route path="/espace-etudiant" element={page(<StudentPortal />)} />
      <Route path="/desabonnement" element={page(<Unsubscribe />)} />
      <Route path="/conditions" element={page(<Terms />)} />
      <Route path="/confidentialite" element={page(<Privacy />)} />
      <Route path="/ecoles" element={page(<Directory />)} />
      <Route path="/examens" element={page(<NationalExams />)} />
      <Route path="/ecoles/:id" element={page(<SchoolProfile />)} />
      <Route path="/dossier/:token" element={page(<AdmissionTracking />)} />
      <Route path="/verifier/recu/:token" element={page(<VerifyReceipt />)} />
      <Route path="/verifier/enseignant/:code" element={page(<VerifyTeacherCard />)} />
      <Route path="/verifier/:code" element={page(<VerifyCard />)} />
      {/* La super administration a sa propre coquille : pas de double menu. */}
      <Route path="/ministere" element={<MinistryGate>{page(<MinistryPortal />)}</MinistryGate>} />
      <Route
        path="/plateforme"
        element={<PlatformGate>{page(<Platform />)}</PlatformGate>}
      />
      <Route
        path="/plateforme/parametres"
        element={(
          <PlatformGate>
            <AppShell />
          </PlatformGate>
        )}
      >
        <Route index element={page(<Settings platformContext />)} />
      </Route>

      <Route
        path="/app"
        element={(
          <RequireAuth>
            <NotMinistry>
              <AccessGate>
                <AppShell />
              </AccessGate>
            </NotMinistry>
          </RequireAuth>
        )}
      >
        <Route index element={page(<StaffLanding />)} />
        <Route path="rapports" element={page(<RoleGate roles={['admin', 'teacher', 'staff', 'parent']} module="analytics" service="analytique"><Reports /></RoleGate>)} />
        <Route path="eleves" element={page(<RoleGate roles={['admin', 'teacher', 'staff']} module="students"><Students /></RoleGate>)} />
        <Route path="mes-enfants" element={page(<RoleGate roles={['parent']}><Students /></RoleGate>)} />
        <Route path="classes" element={page(<RoleGate roles={['admin', 'teacher', 'staff']} module="classes"><Classes /></RoleGate>)} />
        <Route path="enseignants" element={page(<RoleGate roles={['admin', 'staff']} module="teachers"><Teachers /></RoleGate>)} />
        <Route path="equipe" element={page(<RoleGate roles={['admin']}><Team /></RoleGate>)} />
        <Route path="parents" element={page(<RoleGate roles={['admin']}><Parents /></RoleGate>)} />
        <Route path="etablissements" element={page(<RoleGate roles={['admin']}><Schools /></RoleGate>)} />
        <Route path="examens-nationaux" element={page(<RoleGate roles={['admin']}><SchoolNationalExams /></RoleGate>)} />
        <Route path="ministere" element={page(<RoleGate roles={['admin', 'teacher', 'staff']}><SchoolMinistry /></RoleGate>)} />
        <Route path="cantine" element={page(<RoleGate roles={['admin', 'staff']} module="canteen" service="cantine"><Canteen /></RoleGate>)} />
        <Route path="inscriptions" element={page(<RoleGate roles={['admin', 'staff']} module="admissions"><Admissions /></RoleGate>)} />
        <Route path="paiements" element={page(<RoleGate roles={['admin', 'parent', 'staff']} module="payments" service="paiements"><Payments /></RoleGate>)} />
        <Route path="paiements-avances" element={page(<RoleGate roles={['admin', 'staff']} module="finance" service="paiements" permission="finance.manage"><Finance /></RoleGate>)} />
        <Route path="resultats" element={page(<RoleGate roles={['admin', 'teacher', 'parent', 'staff']} module="grades" service="notes"><Results /></RoleGate>)} />
        <Route path="cours" element={page(<RoleGate roles={['admin', 'teacher', 'staff']} module="courses" service="cours_en_ligne"><Courses /></RoleGate>)} />
        <Route path="ressources" element={page(<RoleGate roles={['admin', 'parent']} service="boutique_ressources"><ResourceShop /></RoleGate>)} />
        <Route path="apprendre" element={page(<RoleGate roles={['parent']} service="cours_en_ligne"><Learning /></RoleGate>)} />
        <Route path="tuteur" element={page(<RoleGate roles={['admin', 'teacher', 'parent', 'staff']} module="courses" service="assistant_pedagogique"><TutorPage /></RoleGate>)} />
        <Route path="dictionnaire" element={page(<RoleGate roles={['admin', 'teacher', 'parent', 'staff']}><DictionaryPage /></RoleGate>)} />
        <Route path="calendrier" element={page(<RoleGate roles={['admin', 'teacher', 'parent', 'staff']}><CalendarPage /></RoleGate>)} />
        <Route path="annonces" element={page(<RoleGate roles={['admin', 'teacher', 'parent', 'staff']} module="announcements" service="communication"><Announcements /></RoleGate>)} />
        <Route path="messages" element={page(<RoleGate roles={['admin', 'teacher', 'parent', 'staff']} module="announcements" service="communication"><Messages /></RoleGate>)} />
        <Route path="residences" element={page(<RoleGate roles={['admin', 'teacher', 'staff']} module="residences" service="residences"><Residences /></RoleGate>)} />
        <Route path="facultes" element={page(<RoleGate roles={['admin', 'teacher', 'staff']} module="university" service="universite"><Faculties /></RoleGate>)} />
        <Route path="filieres" element={page(<RoleGate roles={['admin', 'teacher', 'staff']} module="university" service="universite"><Programs /></RoleGate>)} />
        <Route path="unites" element={page(<RoleGate roles={['admin', 'teacher', 'staff']} module="university" service="universite"><Units /></RoleGate>)} />
        <Route path="emploi-du-temps" element={page(<RoleGate roles={['admin', 'teacher', 'staff']} module="timetable" service="emploi_du_temps"><Timetable /></RoleGate>)} />
        <Route path="bibliotheque" element={page(<RoleGate roles={['admin', 'teacher', 'staff']} module="library" service="bibliotheque"><LibraryPage /></RoleGate>)} />
        <Route path="presences" element={page(<RoleGate roles={['admin', 'teacher', 'staff']} module="attendance" service="presences"><Attendance /></RoleGate>)} />
        <Route path="presences-equipe" element={page(<RoleGate roles={['admin', 'teacher', 'staff']}><TeamAttendance /></RoleGate>)} />
        <Route path="cartes" element={page(<RoleGate roles={['admin', 'teacher', 'staff']} module="cards" service="presences"><Cards /></RoleGate>)} />
        <Route path="parametres" element={page(<Settings />)} />
        <Route path="abonnement" element={page(<RoleGate roles={['admin', 'staff']} permission="finance.manage" blockPlatform><Billing /></RoleGate>)} />
        <Route path="assistance" element={page(<RoleGate roles={['admin', 'parent', 'teacher', 'staff']}><Support /></RoleGate>)} />
      </Route>

        <Route path="*" element={<Suspense fallback={<Splash />}><NotFound /></Suspense>} />
      </Routes>
      <InstallInvite />
    </ErrorBoundary>
  );
}
