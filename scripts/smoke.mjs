/**
 * Smoke test de rendu — monte chaque page avec les données réelles de l'API
 * via un rendu SSR et signale toute erreur d'exécution.
 */
import { readFileSync } from 'node:fs';
import { createServer } from 'vite';
import React from 'react';
import { renderToString } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';

const BASE = process.env.BASE_URL || 'http://localhost:3000';

const login = await fetch(`${BASE}/api/auth/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ email: 'direction@schoolnet.academy', password: 'demo1234' }),
});
if (!login.ok) throw new Error('login failed ' + login.status);
const cookie = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
const me = await login.json();

// Session super administrateur : nécessaire pour les routes /api/platform réservées.
const superLogin = await fetch(`${BASE}/api/auth/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ email: 'superadmin@schoolnet.academy', password: 'demo1234' }),
});
const superCookie = superLogin.ok
  ? superLogin.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ')
  : cookie;

const realFetch = async (path, asSuper = false) => {
  const res = await fetch(path.startsWith('http') ? path : `${BASE}${path}`, {
    headers: { cookie: asSuper ? superCookie : cookie },
  });
  if (!res.ok) throw new Error(`${path} -> ${res.status}`);
  return res.json();
};

const vite = await createServer({
  root: new URL('../web', import.meta.url).pathname,
  server: { middlewareMode: true },
  appType: 'custom',
  logLevel: 'error',
});

const { AuthProvider } = await vite.ssrLoadModule('/src/lib/auth.tsx');
const { ToastProvider } = await vite.ssrLoadModule('/src/components/toast.tsx');
const pages = {
  Landing: '/src/pages/Landing.tsx',
  Login: '/src/pages/Login.tsx',
  Dashboard: '/src/pages/Dashboard.tsx',
  Reports: '/src/pages/Reports.tsx',
  Students: '/src/pages/Students.tsx',
  Classes: '/src/pages/Classes.tsx',
  Teachers: '/src/pages/Teachers.tsx',
  Admissions: '/src/pages/Admissions.tsx',
  Payments: '/src/pages/Payments.tsx',
  Finance: '/src/pages/finance/Finance.tsx',
  Courses: '/src/pages/Courses.tsx',
  Announcements: '/src/pages/Announcements.tsx',
  Messages: '/src/pages/Messages.tsx',
  Support: '/src/pages/Support.tsx',
  Results: '/src/pages/Results.tsx',
  Residences: '/src/pages/Residences.tsx',
  Settings: '/src/pages/Settings.tsx',
  Faculties: '/src/pages/Faculties.tsx',
  Programs: '/src/pages/Programs.tsx',
  Units: '/src/pages/Units.tsx',
  Timetable: '/src/pages/Timetable.tsx',
  Library: '/src/pages/Library.tsx',
  Attendance: '/src/pages/Attendance.tsx',
  Cards: '/src/pages/Cards.tsx',
  ResourceShop: '/src/pages/ResourceShop.tsx',
  NotFound: '/src/pages/NotFound.tsx',
  Signup: '/src/pages/Signup.tsx',
  Directory: '/src/pages/Directory.tsx',
  Billing: '/src/pages/Billing.tsx',
  Platform: '/src/pages/Platform.tsx',
  ForgotPassword: '/src/pages/Password.tsx',
  ResetPassword: '/src/pages/Password.tsx',
  Unsubscribe: '/src/pages/Legal.tsx',
  Terms: '/src/pages/Legal.tsx',
  Privacy: '/src/pages/Legal.tsx',
  VerifyCard: '/src/pages/VerifyCard.tsx',
};

const meta = await realFetch('/api/meta');
const currentAcademicYear = meta.currentAcademicYear ?? (() => {
  const date = new Date();
  const start = date.getMonth() >= 8 ? date.getFullYear() : date.getFullYear() - 1;
  return `${start}-${start + 1}`;
})();
const dashboard = await realFetch('/api/dashboard');
const students = await realFetch('/api/students');
const classes = await realFetch('/api/classes');
const teachers = await realFetch('/api/teachers');
const admissions = await realFetch('/api/admissions');
const payments = await realFetch('/api/payments');
const courses = await realFetch('/api/courses');
const announcements = await realFetch('/api/announcements');
const results = await realFetch('/api/grades/results?term=' + encodeURIComponent(meta.currentTerm));
const residences = await realFetch('/api/residences');
const subjects = await realFetch('/api/subjects');
const notificationSettings = await realFetch('/api/notifications/settings');
const studentDetail = await realFetch('/api/students/' + students.items[0].id);
const faculties = await realFetch('/api/faculties');
const programs = await realFetch('/api/programs');
const units = await realFetch('/api/course-units');
const schedules = await realFetch('/api/schedules');
const books = await realFetch('/api/library/books');
const loans = await realFetch('/api/library/loans');
const attendance = await realFetch('/api/attendance?date=' + new Date().toISOString().slice(0, 10));
const attendanceToday = attendance;
const billing = await realFetch('/api/platform/billing');
const catalog = await realFetch('/api/platform/catalog');
const overview = await realFetch('/api/platform/overview', true);
const tenants = await realFetch('/api/platform/tenants', true);
const staff = await realFetch('/api/platform/staff', true);
const subscriptions = await realFetch('/api/platform/subscriptions', true);
const newsletter = await realFetch('/api/platform/newsletter', true);
const sms = await realFetch('/api/platform/sms', true);
const supportTickets = await realFetch('/api/support/tickets');
const messagesInbox = await realFetch('/api/messages?status=ouvert');
const publications = await realFetch('/api/grades/publications');
const integrations = await realFetch('/api/platform/integrations', true);
const notifications = await realFetch('/api/notifications');
const financeSettings = await realFetch('/api/finance/settings');
const financeInvoices = await realFetch('/api/finance/invoices');
const financePlans = await realFetch('/api/finance/fee-plans');
const financeDiscounts = await realFetch('/api/finance/discounts');
const financeCashbook = await realFetch('/api/finance/cashbook');
const financeDunning = await realFetch('/api/finance/dunning');
const financeMomo = await realFetch('/api/finance/momo/intents');
const resourceShopContext = {
  role: 'admin', buyerName: 'Direction Test',
  school: { id: 'tnt_demo', name: 'School Net Academy', kind: 'mixte', institutionType: 'groupe' },
  currency: 'XAF', decimals: 0, country: 'CG', onlineCollection: true,
  paymentReady: true, paymentReason: null,
  operators: [{ code: 'MTN', label: 'MTN MoMo', collectionBps: 450, payoutBps: 300 }],
  classes: [], programs: [],
};
const resourceShopLevels = { items: [] };
const resourceShopResources = { items: [] };
const analytics = await realFetch('/api/analytics/overview');
const noFilters = { search: '', classFilter: '', statusFilter: '', typeFilter: '', genderFilter: '' };

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
const seed = [
  [['meta'], meta],
  [['dashboard'], dashboard],
  [['students', 'children'], students],
  [['students', noFilters], students],
  [['students', 'admin'], students],
  [['classes'], classes],
  [['class', classes.items[0].id], { class: classes.items[0], students: students.items.slice(0, 5) }],
  [['teachers', { search: '', statusFilter: '' }], teachers],
  [['admissions', { search: '' }], admissions],
  [['payments', { search: '', statusFilter: '', methodFilter: '', typeFilter: '' }], payments],
  [['courses', { search: '', statusFilter: '', levelFilter: '' }], courses],
  [['announcements', { search: '' }], announcements],
  [['results', { term: meta.currentTerm, academicYear: currentAcademicYear, classFilter: '' }], results],
  [['residences'], residences],
  [['subjects'], subjects],
  [['notifications', 'settings'], notificationSettings],
  [['student', students.items[0].id], studentDetail],
  [['faculties'], faculties],
  [['faculty', faculties.items[0]?.id], { faculty: faculties.items[0], programs: programs.items }],
  [['programs', '', '', ''], programs],
  [['program', programs.items[0]?.id], { program: programs.items[0], units: units.items, students: students.items.slice(0, 5) }],
  [['units', '', '', ''], units],
  [['schedules', '', ''], schedules],
  [['books', '', '', ''], books],
  [['loans', '', ''], loans],
  [['attendance', new Date().toISOString().slice(0, 10), '', '', 'Journée'], attendanceToday],
  [['analytics', 'overview'], analytics],
  [['me'], { user: me.user }],
  [['billing'], billing],
  [['catalog'], catalog],
  [['platform', 'overview'], overview],
  [['platform', 'tenants', '', ''], tenants],
  [['platform', 'staff'], staff],
  [['platform', 'subscriptions'], subscriptions],
  [['platform', 'newsletter'], newsletter],
  [['platform', 'sms'], sms],
  [['support', 'tickets'], supportTickets],
  [['messages', 'ouvert'], messagesInbox],
  [['messages', 'ouvert', 'dashboard'], messagesInbox],
  [['publications'], publications],
  [['publications', 'dashboard'], publications],
  [['platform', 'integrations'], integrations],
  [['notifications'], notifications],
  [['finance', 'settings'], financeSettings],
  [['finance', 'invoices', 'resume'], financeInvoices],
  [['finance', 'invoices', { search: '', statusFilter: '', overdueOnly: false }], financeInvoices],
  [['finance', 'fee-plans'], financePlans],
  [['finance', 'fee-plans', { search: '', yearFilter: '', statusFilter: '' }], financePlans],
  [['finance', 'discounts'], financeDiscounts],
  [['finance', 'cashbook', new Date().toISOString().slice(0, 10)], financeCashbook],
  [['finance', 'dunning'], financeDunning],
  [['finance', 'momo'], financeMomo],
  [['resource-shop', 'context'], resourceShopContext],
  [['resource-shop', 'levels'], resourceShopLevels],
  [['resource-shop', 'resources', 'admin', ''], resourceShopResources],
  [['public', 'schools'], {
    items: [
      {
        id: 'tnt_demo', name: 'School Net Academy', kind: 'mixte', kindLabel: 'Groupe scolaire',
        city: 'Brazzaville', country: 'Congo', countryCode: 'CG', currency: 'XAF',
        presentation: 'École primaire et collège, cantine et transport scolaire.',
        admissionsOpen: true, counts: { students: 238, classes: 9, teachers: 12 },
      },
      {
        id: 'tnt_univ', name: 'Institut Supérieur de Brazzaville', kind: 'universite', kindLabel: 'Université',
        city: 'Brazzaville', country: 'Congo', countryCode: 'CG', currency: 'XAF',
        presentation: null, admissionsOpen: false, counts: { students: 0, classes: 0, teachers: 0 },
      },
    ],
    total: 2,
    countries: ['Congo'],
    kinds: [{ id: 'ecole', label: 'École' }, { id: 'universite', label: 'Université' }, { id: 'mixte', label: 'Groupe scolaire' }],
    open: 1,
  }],
];
for (const [key, data] of seed) queryClient.setQueryData(key, data);

const user = me.user;
const routes = {
  Dashboard: '/app',
  Reports: '/app/rapports',
  Students: '/app/eleves',
  Classes: '/app/classes',
  Teachers: '/app/enseignants',
  Admissions: '/app/inscriptions',
  Payments: '/app/paiements',
  Finance: '/app/paiements-avances',
  Courses: '/app/cours',
  Announcements: '/app/annonces',
  Messages: '/app/messages',
  Support: '/app/assistance',
  Results: '/app/resultats',
  Settings: '/app/parametres',
  Faculties: '/app/facultes',
  Programs: '/app/filieres',
  Units: '/app/unites',
  Timetable: '/app/emploi-du-temps',
  Library: '/app/bibliotheque',
  Attendance: '/app/presences',
  Cards: '/app/cartes',
  ResourceShop: '/app/ressources',
  Login: '/connexion',
  Landing: '/',
  Signup: '/inscription',
  Directory: '/ecoles',
  Billing: '/app/abonnement',
  Platform: '/plateforme',
  ForgotPassword: '/mot-de-passe-oublie',
  ResetPassword: '/reinitialiser',
  Unsubscribe: '/desabonnement',
  Terms: '/conditions',
  Privacy: '/confidentialite',
  VerifyCard: '/verifier/SNA-26-TEST01',
  NotFound: '/nope',
};

// Éléments fonctionnels qui doivent apparaître sur chaque page.
const EXPECTATIONS = {
  Dashboard: ['Tableau de bord'],
  Reports: ['Rapports', 'Recouvrement', 'Imprimer', 'Télécharger PDF'],
  Students: ['Élèves', 'Exporter', 'Nouvel élève'],
  Classes: ['Classes'],
  Teachers: ['Enseignants', 'Exporter'],
  Admissions: ['Inscriptions'],
  Payments: ['Paiements', 'Exporter', 'Imprimer / PDF'],
  Finance: ['Paiements avancés', 'Plans de frais'],
  Courses: ['Cours'],
  Announcements: ['Annonces'],
  Messages: ['Messagerie', 'Nouvelle conversation'],
  Support: ['Assistance', 'Ouvrir un ticket'],
  Results: ['Notes', 'bulletins', 'Exporter'],
  Residences: ['Résidences'],
  Settings: ['Paramètres', 'Sécurité'],
  Faculties: ['Facultés'],
  Programs: ['Filières'],
  Units: ['Unités'],
  Timetable: ['Emploi du temps'],
  Library: ['Bibliothèque', 'Exporter'],
  Cards: ['Cartes scolaires', 'Pointer par carte', 'Planche'],
  ResourceShop: ['Boutique de ressources pédagogiques', 'Règlement des ventes', 'Catalogue de ressources'],
  Attendance: ['Présences', 'Exporter'],
  Login: ['Se connecter'],
  Landing: ['School Net', 'Tarifs', 'Newsletter'],
  Signup: ['Créer mon établissement', 'Pays'],
  Directory: ['Inscription en ligne', 'Institut Supérieur', 'Inscriptions ouvertes'],
  Billing: ['Abonnement', 'Mobile Money', 'Mes reçus'],
  Platform: ['Super administration', 'Établissements'],
  ForgotPassword: ['Mot de passe oublié'],
  ResetPassword: ['Lien invalide'],
  Unsubscribe: ['Se désabonner'],
  Terms: ['Dernière mise à jour'],
  Privacy: ['Politique de confidentialité'],
  VerifyCard: ['Contrôle d’authenticité'],
};


let failures = 0;
for (const [name, path] of Object.entries(pages)) {
  try {
    const mod = await vite.ssrLoadModule(path);
    const Component = mod[name];
    if (!Component) throw new Error(`Composant ${name} introuvable dans ${path}`);
    const html = renderToString(
      React.createElement(QueryClientProvider, { client: queryClient },
        React.createElement(MemoryRouter, { initialEntries: [routes[name] ?? '/'] },
          React.createElement(AuthProvider, { initialUser: name === 'Login' || name === 'Landing' ? null : user },
            React.createElement(ToastProvider, null,
              React.createElement(Component, null))))),
    );
    const chars = html.length;
    const text = html.replace(/<[^>]*>/g, ' ');
    const suspicious = /undefined|NaN/.test(text);
    if (process.env.DUMP === name) console.log(`\n[${name}] ${text.replace(/\s+/g, ' ').slice(0, 900)}\n`);
    const missing = (EXPECTATIONS[name] ?? []).filter((needle) => !html.includes(needle));
    // Le bouton individuel n’existe que lorsqu’un élève apparaît dans le tableau.
    if (name === 'Results' && results.items.length > 0 && !html.includes('Bulletin')) missing.push('Bulletin');
    // L’action de création est volontairement masquée aux profils sans droit.
    if (name === 'Residences' && residences.canManage && !html.includes('Nouvelle résidence')) missing.push('Nouvelle résidence');
    const status = !chars || missing.length ? '✗' : suspicious ? '⚠' : '✓';
    console.log(
      `${status} ${name.padEnd(14)} ${String(chars).padStart(6)} car.`
      + `${suspicious ? ' (texte suspect)' : ''}`
      + `${missing.length ? ` (manquant : ${missing.join(', ')})` : ''}`,
    );
    if (!chars || missing.length) failures++;
  } catch (error) {
    failures++;
    console.error(`✗ ${name}: ${error.message}`);
    if (process.env.VERBOSE) console.error(error);
  }
}

// Couverture affichée avant paiement : 22 marchés uniques, sans promesse d'activation.
try {
  const { MonerailsCoverage, MONERAILS_COVERAGE } = await vite.ssrLoadModule('/src/components/monerails-coverage.tsx');
  const allCountries = MONERAILS_COVERAGE.flatMap((group) => group.countries);
  if (allCountries.length !== 22 || new Set(allCountries.map(([code]) => code)).size !== 22) throw new Error('liste incomplète ou répétée');
  const html = renderToString(React.createElement(MonerailsCoverage, { schoolCountry: 'CG' }));
  for (const [, name] of allCountries) if (!html.includes(name)) throw new Error(`${name} non affiché`);
  if (!html.includes('établissement') || !html.includes('disponibilité effective')) throw new Error('conditions de disponibilité absentes');
  const other = renderToString(React.createElement(MonerailsCoverage, { schoolCountry: 'FR' }));
  if (!other.includes('hors de cette liste')) throw new Error('pays non couvert non signalé');
  console.log('✓ Paiement : 22 pays Monerails et conditions de disponibilité');
} catch (error) { failures += 1; console.error(`✗ Pays Monerails : ${error.message}`); }

// Publication de partenaires : rendu réel sans doublons accessibles ni liens inventés.
try {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(['site-content'], { content: {
    partners: [
      { name: 'Partenaire test', description: 'Éducation', logoUrl: '', website: 'https://example.com/' },
      { name: 'Collaborateur test', description: '', logoUrl: '', website: '' },
    ],
    pricing: { plans: [
      { id: 'essentiel', name: 'Essentiel', tagline: 'Plan test', price: 15000, period: 'mois', features: ['Élèves'] },
      { id: 'pro', name: 'Pro', tagline: 'Plan test', price: 45000, period: 'mois', features: ['Facultés'] },
      { id: 'universite', name: 'Université', tagline: 'Interne', price: 987654321, period: 'an', manualOnly: true, features: ['PRIVATE_UNIVERSITY_PRICE_987654321'] },
    ] },
  } });
  const { Landing } = await vite.ssrLoadModule('/src/pages/Landing.tsx');
  const html = renderToString(React.createElement(QueryClientProvider, { client },
    React.createElement(MemoryRouter, null, React.createElement(Landing))));
  if (!html.includes('Partenaire test') || !html.includes('Ouvrir le menu') || !html.includes('ecoliers-classe.jpg') || !html.includes('aria-hidden="true"')) throw new Error('contenu ou navigation manquants');
  if ((html.match(/class="lp-price(?: popular)?"/g) ?? []).length !== 2) throw new Error('les tarifs publics doivent afficher uniquement Essentiel et Pro');
  if (/class="lp-price-name">Université/.test(html) || html.includes('PRIVATE_UNIVERSITY_PRICE_987654321')) throw new Error('le tarif ou les détails internes Université sont visibles');
  if (!html.includes('Université ou institut ?') || !html.includes('Contacter le support')) throw new Error('message distinct de contact universitaire absent');
  client.setQueryData(['site-content'], { content: { illustrations: [
    { src: '/api/content/assets/11111111111111111111111111111111', alt: 'Salle de classe' },
    { src: '/api/content/assets/22222222222222222222222222222222', alt: 'Bibliothèque' },
  ] } });
  const gallery = renderToString(React.createElement(QueryClientProvider, { client }, React.createElement(MemoryRouter, null, React.createElement(Landing))));
  if (!gallery.includes('Salle de classe') || !gallery.includes('Image suivante') || !gallery.includes('Mettre en pause')) throw new Error('carrousel accessible absent');
  client.setQueryData(['site-content'], { content: { illustrations: [] } });
  const noImages = renderToString(React.createElement(QueryClientProvider, { client }, React.createElement(MemoryRouter, null, React.createElement(Landing))));
  if (noImages.includes('lp-community-image') || !noImages.includes('lp-hero-inner-no-image')) throw new Error('suppression des images ignorée');
  console.log('✓ Accueil : illustration, menu mobile, carrousel et partenaires');
} catch (error) { failures += 1; console.error(`✗ Accueil partenaires : ${error.message}`); }

/* ------------------ Tableaux de bord par rôle (données réelles) ------------ */
/*
 * Chaque profil a son propre tableau de bord. On rend celui de l'enseignant, du
 * parent et d'un membre du personnel avec les vraies données de l'API, et on
 * vérifie ce qui doit — et ne doit pas — y apparaître.
 */
async function loginAs(email, password = 'demo1234') {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  if (!res.ok) return null;
  const cookieHeader = res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  const body = await res.json();
  return { cookie: cookieHeader, user: body.user };
}

async function renderDashboard(session, queryKey) {
  const dashboard = await fetch(`${BASE}/api/dashboard`, { headers: { cookie: session.cookie } });
  if (!dashboard.ok) throw new Error(`/api/dashboard → ${dashboard.status}`);
  const data = await dashboard.json();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(queryKey, data);
  client.setQueryData(['auth', 'me'], { user: session.user });
  const { Dashboard } = await vite.ssrLoadModule('/src/pages/Dashboard.tsx');
  const { AuthProvider: Auth } = await vite.ssrLoadModule('/src/lib/auth.tsx');
  const { ToastProvider: Toasts } = await vite.ssrLoadModule('/src/components/toast.tsx');
  const html = renderToString(
    React.createElement(QueryClientProvider, { client },
      React.createElement(MemoryRouter, { initialEntries: ['/app'] },
        React.createElement(Auth, { initialUser: session.user },
          React.createElement(Toasts, null, React.createElement(Dashboard, null))))),
  );
  return { html, data };
}

const roleDashboards = [
  { label: 'Enseignant', email: 'prof.mbemba@schoolnet.academy', key: ['dashboard', 'teacher'],
    expected: ['Tableau de bord', 'Séances du jour', 'Mes classes', 'Mes cours en ligne', 'Dernières notes saisies'],
    forbidden: ['Encaissements', 'Reste à recouvrer', 'Recouvrement'] },
  { label: 'Parent', email: 'parent.ondongo@schoolnet.academy', key: ['dashboard', 'parent'],
    expected: ['Tableau de bord', 'Mes enfants', 'Emploi du temps du jour', 'Assiduité récente'],
    forbidden: ['Recouvrement', 'Élèves actifs', 'Encaissements'] },
];

// Compte du personnel : créé une fois par la direction (rôle bibliothécaire).
const staffEmail = 'personnel.smoke@schoolnet.academy';
const staffPassword = 'Smoke!2026-personnel';
let staffSession = await loginAs(staffEmail, staffPassword);
if (!staffSession) {
  await fetch(`${BASE}/api/team`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({
      name: 'Awa Smoke', email: staffEmail, staffRole: 'bibliothecaire', password: staffPassword,
    }),
  });
  staffSession = await loginAs(staffEmail, staffPassword);
}
roleDashboards.push({
  label: 'Personnel', session: staffSession, key: ['dashboard', 'staff'],
  expected: ['Tableau de bord', 'Mes domaines de travail'],
  forbidden: ['Recouvrement', 'Encaissements', 'Caisse du jour'],
});

console.log('\nTableaux de bord par rôle :');
for (const role of roleDashboards) {
  const session = role.session ?? await loginAs(role.email);
  if (!session) {
    if (role.label === 'Personnel') {
      // Un membre d'équipe créé reçoit un lien d'accès sécurisé (mot de passe non
      // transmis) : le test ne peut pas se connecter à ce compte sans boîte mail.
      // Le scénario est donc signalé non vérifié, sans faire échouer la chaîne.
      console.warn(`⚠ ${role.label} : compte créé par lien sécurisé, tableau de bord non vérifié par ce test`);
      continue;
    }
    console.error(`✗ ${role.label} : connexion impossible`);
    failures += 1;
    continue;
  }
  try {
    const { html } = await renderDashboard(session, role.key);
    const text = html.replace(/<[^>]*>/g, ' ');
    const missing = role.expected.filter((needle) => !text.includes(needle));
    const leaks = role.forbidden.filter((needle) => text.includes(needle));
    const suspicious = /undefined|NaN/.test(text);
    const ok = html.length > 500 && !missing.length && !leaks.length && !suspicious;
    console.log(
      `${ok ? '✓' : '✗'} ${role.label.padEnd(12)} ${String(html.length).padStart(6)} car.`
      + `${missing.length ? ` (manquant : ${missing.join(', ')})` : ''}`
      + `${leaks.length ? ` (donnée non autorisée : ${leaks.join(', ')})` : ''}`
      + `${suspicious ? ' (texte suspect)' : ''}`,
    );
    if (!ok) failures += 1;
  } catch (error) {
    failures += 1;
    console.error(`✗ ${role.label} : ${error.message}`);
  }
}

// La page « Mes enfants » est rendue avec la session et les seules fiches du parent.
try {
  const session = await loginAs('parent.ondongo@schoolnet.academy');
  if (!session) throw new Error('connexion parent impossible');
  const response = await fetch(`${BASE}/api/students`, { headers: { cookie: session.cookie } });
  if (!response.ok) throw new Error(`enfants : ${response.status}`);
  const children = await response.json();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(['students', noFilters], children);
  const { Students } = await vite.ssrLoadModule('/src/pages/Students.tsx');
  const html = renderToString(React.createElement(QueryClientProvider, { client },
    React.createElement(MemoryRouter, { initialEntries: ['/app/mes-enfants'] },
      React.createElement(AuthProvider, { initialUser: session.user },
        React.createElement(ToastProvider, null, React.createElement(Students))))));
  if (!html.includes('Mes enfants') || (children.items.length && !html.includes('Voir la fiche')) || html.includes('Nouvel élève')) {
    throw new Error('cartes familiales absentes ou action direction affichée');
  }
  console.log(`✓ Mes enfants (parent) · ${children.items.length} fiche(s)`);
} catch (error) {
  failures += 1;
  console.error(`✗ Mes enfants (parent) : ${error.message}`);
}

/* --------------------- Garde-fous d'impression ---------------------------- */
/*
 * Les cartes ont déjà été imprimées une fois avec toute la page autour et la
 * carte coupée : ces contrôles empêchent le retour de cette régression.
 */
const src = (relative) => readFileSync(new URL(`../web/src/${relative}`, import.meta.url), 'utf8');
const guards = [
  ['Rien ne s’imprime que la planche', src('styles.css').includes('body.printing-sheet > #root')],
  ['Carte seule au format 85,6 × 54 mm', src('components/card-print-sheet.tsx').includes('size: 85.6mm 54mm')],
  ['Recto puis verso sur deux pages', src('components/card-print-sheet.tsx').includes('print-section-break')],
  [
    'Mur d’abonnement : redirection vers l’écran de paiement',
    src('lib/api.ts').includes('ABONNEMENT_REQUIS')
      && src('lib/api.ts').includes('onPaymentRequired')
      && src('components/layout.tsx').includes('onPaymentRequired'),
  ],
  ['Élèves : la carte remplace la page à l’impression', src('pages/Students.tsx').includes('CardPrintSheet')],
  ['Cartes : planche et carte seule', src('pages/Cards.tsx').includes('CardPrintSheet')],
  [
    'NFC : lien visible, sélectionnable, copiable et programmable',
    src('pages/Cards.tsx').includes('Lien à inscrire sur le badge NFC')
      && src('pages/Cards.tsx').includes('value={nfcLinkPurpose}')
      && src('pages/Cards.tsx').includes('copyCardLink(selectedLive, nfcLinkPurpose)')
      && src('pages/Cards.tsx').includes('writeNfc(selectedLive, nfcLinkPurpose)')
      && src('pages/Cards.tsx').includes('value="verify"')
      && src('pages/Cards.tsx').includes('value="attendance"')
      && src('pages/VerifyCard.tsx').includes('canSignAttendance'),
  ],
  [
    'NFC : la destination de pointage est reprise après connexion',
    src('App.tsx').includes('location.pathname}${location.search}${location.hash')
      && src('App.tsx').includes('encodeURIComponent(requestedPath)'),
  ],
  ['Bulletin : la page Notes ne s’imprime plus', src('pages/Results.tsx').includes('useIsolatedPrint')],
  ['Ancienne impression retirée', !src('pages/Students.tsx').includes('printing-card') && !src('styles.css').includes('printing-card')],
];
const guardFailures = guards.filter(([, ok]) => !ok).map(([label]) => label);
console.log(`\nImpression : ${guards.length - guardFailures.length}/${guards.length}`);
for (const [label, ok] of guards) if (!ok) console.error(`✗ ${label}`);
failures += guardFailures.length;

await vite.close();
console.log(failures ? `\n${failures} page(s) en échec` : '\nToutes les pages se rendent correctement.');
process.exit(failures ? 1 : 0);
