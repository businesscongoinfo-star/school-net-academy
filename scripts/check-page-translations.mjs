import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { API } from 'typescript/unstable/sync';
import * as ts from 'typescript/unstable/ast';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sourceRoot = path.join(root, 'web', 'src');
const strict = process.argv.includes('--strict');
const selectedFiles = process.argv
  .filter((argument) => argument.startsWith('--file='))
  .map((argument) => argument.slice('--file='.length).replaceAll('\\', '/'));
const COMPONENT_TEXT_PROPS = {
  Field: ['label', 'hint', 'error'],
  PageHeader: ['title', 'subtitle'],
  EmptyState: ['title', 'description'],
  SectionHead: ['title'],
  StatCard: ['label'],
  IconButton: ['label'],
  Modal: ['title', 'description'],
  Drawer: ['label'],
  ConfirmDialog: ['title', 'description', 'confirmLabel'],
};

function propertyName(node) {
  if (!node) return undefined;
  if (ts.isIdentifier(node) || ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  return undefined;
}

function objectProperties(sourceFile, variableName) {
  const result = [];
  function visit(node) {
    if (ts.isVariableStatement(node)) {
      for (const declaration of node.declarationList.declarations) {
        if (declaration.name?.text !== variableName || !declaration.initializer || !ts.isObjectLiteralExpression(declaration.initializer)) continue;
        result.push(...declaration.initializer.properties.filter(ts.isPropertyAssignment));
      }
    }
    node.forEachChild(visit);
  }
  visit(sourceFile);
  return result;
}

function keys(sourceFile, variableName) {
  return new Set(objectProperties(sourceFile, variableName).map((property) => propertyName(property.name)).filter(Boolean));
}

function decodeEntities(value) {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_match, decimal) => String.fromCodePoint(Number(decimal)))
    .replace(/&#x([\da-f]+);/gi, (_match, hex) => String.fromCodePoint(Number.parseInt(hex, 16)));
}

function normalizeJsxText(raw) {
  const lines = raw.replace(/\r/g, '').split('\n');
  let lastNonEmpty = lines.length - 1;
  while (lastNonEmpty >= 0 && /^\s*$/.test(lines[lastNonEmpty])) lastNonEmpty -= 1;
  if (lastNonEmpty < 0) return '';
  const output = [];
  for (let index = 0; index <= lastNonEmpty; index += 1) {
    let line = lines[index].replace(/\t/g, ' ');
    if (index !== 0) line = line.replace(/^\s+/, '');
    if (index !== lastNonEmpty) line = line.replace(/\s+$/, '');
    if (line) output.push(line);
  }
  return decodeEntities(output.join(' '));
}

function expressionString(node) {
  if (!node) return undefined;
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isJsxExpression(node) && node.expression && (ts.isStringLiteral(node.expression) || ts.isNoSubstitutionTemplateLiteral(node.expression))) {
    return node.expression.text;
  }
  return undefined;
}

const nonTranslatableSamples = new Set([
  'School Net IA',
  'School Net Academy.',
  'Merveille Ondongo',
  'Nadège Ondongo',
  'Aya',
  'Mbemba',
  'Bacongo, Brazzaville',
  '6ème A',
  'PDF · FR',
]);

function isCandidate(value, kind) {
  const source = value.trim();
  if (!source || !/[A-Za-zÀ-ÖØ-öø-ÿ]/u.test(source)) return false;
  if (nonTranslatableSamples.has(source)) return false;
  if (/^[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}$/u.test(source)) return false;
  if (/^\d[\d\s.,]*\s?(?:FCFA|CFA|€|\$)$/iu.test(source)) return false;
  if (/^\/[A-Za-z0-9/_-]+$/u.test(source)) return false;
  if (kind === 'attribute' && (/[;\r\n]/u.test(source))) return false;
  return true;
}

const api = new API({ cwd: root });
try {
  const snapshot = api.updateSnapshot({ openProjects: [path.join(root, 'web', 'tsconfig.json')] });
  const project = snapshot.getProjects().find((candidate) => candidate.configFileName === path.join(root, 'web', 'tsconfig.json'));
  if (!project) throw new Error('Could not open web/tsconfig.json with the TypeScript API.');
  const program = project.program;
  const load = (relative) => program.getSourceFile(path.join(sourceRoot, relative));
  const languageSource = load('lib/language.ts');
  const dashboardSource = load('lib/dashboard-translations.ts');
  const courseSource = load('lib/course-translations.ts');
  const uiSource = load('lib/ui-translations.ts');
  const pageSource = load('lib/page-translations.ts');
  const focusedPageSource = load('lib/focused-page-translations.ts');
  const platformAdminSource = load('lib/platform-admin-translations.ts');
  const landingSource = load('lib/landing-translations.ts');
  if (!languageSource || !dashboardSource || !courseSource || !uiSource || !pageSource || !focusedPageSource || !platformAdminSource || !landingSource) throw new Error('Could not load the translation catalogues.');

  const shared = new Set([
    ...keys(dashboardSource, 'DASHBOARD_TRANSLATIONS'),
    ...keys(courseSource, 'COURSE_TRANSLATIONS'),
    ...keys(uiSource, 'UI_TRANSLATIONS'),
    ...keys(pageSource, 'PAGE_TRANSLATIONS'),
    ...keys(focusedPageSource, 'FOCUSED_PAGE_TRANSLATIONS'),
    ...keys(platformAdminSource, 'PLATFORM_ADMIN_TRANSLATIONS'),
    ...keys(landingSource, 'LANDING_TRANSLATIONS'),
  ]);
  const available = {
    en: new Set([...shared, ...keys(languageSource, 'strings')]),
    sw: new Set([...shared, ...keys(languageSource, 'strings')]),
    ar: new Set([...shared, ...keys(languageSource, 'strings')]),
    pt: new Set([...shared, ...keys(languageSource, 'portuguese')]),
  };

  const candidates = new Map();
  const add = (value, kind, file) => {
    if (!isCandidate(value, kind)) return;
    const source = value.trim();
    if (!candidates.has(source)) candidates.set(source, { kinds: new Set(), files: new Set() });
    candidates.get(source).kinds.add(kind);
    candidates.get(source).files.add(path.relative(sourceRoot, file));
  };

  const files = program.getSourceFileNames().filter((file) => {
    const relative = path.relative(sourceRoot, file).replaceAll('\\', '/');
    const matchesSelection = !selectedFiles.length || selectedFiles.some((selected) => relative === selected);
    return file.startsWith(`${sourceRoot}${path.sep}`)
      && file.endsWith('.tsx')
      && matchesSelection
      && (file.includes(`${path.sep}pages${path.sep}`) || file.includes(`${path.sep}components${path.sep}`) || file === path.join(sourceRoot, 'App.tsx'));
  });

  for (const file of files) {
    const sourceFile = program.getSourceFile(file);
    if (!sourceFile) continue;
    function visit(node) {
      if (ts.isJsxText(node)) add(normalizeJsxText(node.text), 'JSX text', file);
      if (ts.isJsxAttribute(node)) {
        const attribute = node.name?.getText(sourceFile);
        if (['placeholder', 'title', 'alt', 'aria-label', 'aria-description'].includes(attribute)) {
          const value = expressionString(node.initializer);
          if (value !== undefined) add(decodeEntities(value), 'attribute', file);
        }
        const ownerTag = node.parent?.parent?.tagName?.getText(sourceFile);
        if (COMPONENT_TEXT_PROPS[ownerTag]?.includes(attribute)) {
          const value = expressionString(node.initializer);
          if (value !== undefined) add(decodeEntities(value), `${ownerTag} ${attribute}`, file);
        }
        if (attribute?.startsWith('data-sna-i18n-')) {
          const value = expressionString(node.initializer);
          if (value !== undefined) add(decodeEntities(value), 'localized attribute', file);
        }
        if (attribute === 'source' && node.parent?.parent?.tagName?.getText(sourceFile) === 'StaticText') {
          const value = expressionString(node.initializer);
          if (value !== undefined) add(decodeEntities(value), 'StaticText', file);
        }
      }
      if (ts.isCallExpression(node) && node.arguments?.length) {
        const expressionName = ts.isIdentifier(node.expression) ? node.expression.text : undefined;
        if (['t', '__snaT', 'translate', 'translateStaticUI'].includes(expressionName)) {
          const value = expressionString(node.arguments[0]);
          if (value !== undefined) add(decodeEntities(value), 'translation call', file);
        }
      }
      node.forEachChild(visit);
    }
    visit(sourceFile);
  }

  const missingByLanguage = Object.fromEntries(['en', 'sw', 'ar', 'pt'].map((language) => [language, new Set()]));
  const byFile = new Map();
  for (const [source, record] of candidates) {
    for (const language of Object.keys(missingByLanguage)) {
      if (!available[language].has(source)) missingByLanguage[language].add(source);
    }
    if (Object.keys(missingByLanguage).some((language) => !available[language].has(source))) {
      for (const file of record.files) {
        if (!byFile.has(file)) byFile.set(file, new Set());
        byFile.get(file).add(source);
      }
    }
  }

  const unresolved = new Set(Object.values(missingByLanguage).flatMap((set) => [...set]));
  console.log(`Inventoried ${candidates.size} distinct static UI strings across ${files.length} TSX files.`);
  console.log(`Untranslated source keys: ${unresolved.size} (EN ${missingByLanguage.en.size}, SW ${missingByLanguage.sw.size}, AR ${missingByLanguage.ar.size}, PT ${missingByLanguage.pt.size}).`);
  if (unresolved.size) {
    console.log('Most affected files (distinct missing strings):');
    for (const [file, sources] of [...byFile].sort((left, right) => right[1].size - left[1].size).slice(0, 15)) {
      console.log(`  ${String(sources.size).padStart(4)} ${file}`);
    }
    console.log('Sample missing keys:');
    for (const source of [...unresolved].slice(0, 25)) console.log(`  - ${source}`);
    if (process.argv.includes('--list')) {
      console.log('All missing keys (one JSON string per line):');
      for (const source of [...unresolved].sort()) console.log(JSON.stringify(source));
    }
  }
  if (strict && unresolved.size) process.exitCode = 1;
} finally {
  api.close();
}
