import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { API } from 'typescript/unstable/sync';
import * as ts from 'typescript/unstable/ast';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const write = process.argv.includes('--write');
const sourceRoot = path.join(root, 'web', 'src');
const languageFile = path.join(sourceRoot, 'lib', 'language.ts');
const dashboardFile = path.join(sourceRoot, 'lib', 'dashboard-translations.ts');
const courseFile = path.join(sourceRoot, 'lib', 'course-translations.ts');
const uiFile = path.join(sourceRoot, 'lib', 'ui-translations.ts');
const pageFile = path.join(sourceRoot, 'lib', 'page-translations.ts');
const COMPONENT_TEXT_PROPS = {
  Field: ['label', 'hint', 'error'],
  PageHeader: ['title', 'subtitle'],
  EmptyState: ['title', 'description'],
  SectionHead: ['title'],
  StatCard: ['label'],
};

function propertyName(node, sourceFile) {
  if (!node) return undefined;
  if (ts.isIdentifier(node) || ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text;
  }
  return node.getText(sourceFile);
}

function keysForVariable(sourceFile, variableName) {
  const keys = new Set();
  function visit(node) {
    if (ts.isVariableStatement(node)) {
      for (const declaration of node.declarationList.declarations) {
        if (declaration.name?.text !== variableName || !declaration.initializer || !ts.isObjectLiteralExpression(declaration.initializer)) continue;
        for (const property of declaration.initializer.properties) {
          if (!ts.isPropertyAssignment(property)) continue;
          const key = propertyName(property.name, sourceFile);
          if (key) keys.add(key);
        }
      }
    }
    node.forEachChild(visit);
  }
  visit(sourceFile);
  return keys;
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

function isTextual(value) {
  return value.trim().length > 0 && /[A-Za-zÀ-ÖØ-öø-ÿ]/u.test(value);
}

function expressionString(node) {
  if (!node) return undefined;
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isJsxExpression(node) && node.expression && (ts.isStringLiteral(node.expression) || ts.isNoSubstitutionTemplateLiteral(node.expression))) {
    return node.expression.text;
  }
  return undefined;
}

const api = new API({ cwd: root });
try {
  const snapshot = api.updateSnapshot({ openProjects: [path.join(root, 'web', 'tsconfig.json')] });
  const project = snapshot.getProjects().find((candidate) => candidate.configFileName === path.join(root, 'web', 'tsconfig.json'));
  if (!project) throw new Error('Could not open web/tsconfig.json with the TypeScript API.');
  const program = project.program;
  const languageSource = program.getSourceFile(languageFile);
  const dashboardSource = program.getSourceFile(dashboardFile);
  const courseSource = program.getSourceFile(courseFile);
  const uiSource = program.getSourceFile(uiFile);
  const pageSource = program.getSourceFile(pageFile);
  if (!languageSource || !dashboardSource || !courseSource || !uiSource || !pageSource) {
    throw new Error('Could not load the translation catalogues.');
  }

  const sharedKeys = new Set([
    ...keysForVariable(dashboardSource, 'DASHBOARD_TRANSLATIONS'),
    ...keysForVariable(courseSource, 'COURSE_TRANSLATIONS'),
    ...keysForVariable(uiSource, 'UI_TRANSLATIONS'),
    ...keysForVariable(pageSource, 'PAGE_TRANSLATIONS'),
  ]);
  const enSwArKeys = new Set([...sharedKeys, ...keysForVariable(languageSource, 'strings')]);
  const portugueseKeys = new Set([...sharedKeys, ...keysForVariable(languageSource, 'portuguese')]);
  const completeKeys = new Set([...enSwArKeys].filter((key) => portugueseKeys.has(key)));

  const eligible = program.getSourceFileNames().filter((file) => (
    file.startsWith(`${sourceRoot}${path.sep}`) && file.endsWith('.tsx')
  ));
  let changedFiles = 0;
  let textNodes = 0;
  let attributes = 0;
  const editsByFile = [];

  for (const file of eligible) {
    const sourceFile = program.getSourceFile(file);
    if (!sourceFile) continue;
    const sourceText = fs.readFileSync(file, 'utf8');
    const edits = [];
    let usesStaticText = false;

    function visit(node) {
      if (ts.isJsxText(node)) {
        const value = normalizeJsxText(node.text);
        const key = value.trim();
        if (isTextual(value) && completeKeys.has(key)) {
          const parentTag = node.parent?.openingElement?.tagName?.getText(sourceFile)?.toLowerCase();
          if (parentTag !== 'script' && parentTag !== 'style') {
            edits.push({
              start: node.pos,
              end: node.end,
              text: `{<StaticText source={${JSON.stringify(value)}} />}`,
            });
            usesStaticText = true;
            textNodes += 1;
          }
        }
      }

      if (ts.isJsxAttribute(node) && node.initializer) {
        const attribute = node.name?.getText(sourceFile);
        const ownerTag = node.parent?.parent?.tagName?.getText(sourceFile);
        const componentTextProp = COMPONENT_TEXT_PROPS[ownerTag]?.includes(attribute);
        const propValue = componentTextProp ? expressionString(node.initializer) : undefined;
        if (propValue !== undefined) {
          const value = decodeEntities(propValue);
          const key = value.trim();
          if (isTextual(value) && completeKeys.has(key)) {
            edits.push({
              start: node.initializer.getStart(sourceFile),
              end: node.initializer.end,
              text: `{<StaticText source={${JSON.stringify(value)}} />}`,
            });
            usesStaticText = true;
            attributes += 1;
          }
        } else if (
          ts.isStringLiteral(node.initializer)
          && ['placeholder', 'title', 'alt', 'aria-label', 'aria-description'].includes(attribute)
        ) {
          const value = decodeEntities(node.initializer.text);
          const key = value.trim();
          const markerName = `data-sna-i18n-${attribute}`;
          const siblings = node.parent?.properties ?? [];
          const alreadyMarked = siblings.some((sibling) => (
            ts.isJsxAttribute(sibling) && sibling.name?.getText(sourceFile) === markerName
          ));
          if (isTextual(value) && completeKeys.has(key) && !alreadyMarked) {
            edits.push({
              start: node.end,
              end: node.end,
              text: ` ${markerName}={${JSON.stringify(value)}}`,
            });
            attributes += 1;
          }
        }
      }

      node.forEachChild(visit);
    }
    visit(sourceFile);

    if (usesStaticText) {
      const hasImport = sourceFile.statements.some((statement) => (
        ts.isImportDeclaration(statement)
        && statement.moduleSpecifier?.text?.endsWith('static-text')
      ));
      if (!hasImport) {
        const importPath = path.relative(path.dirname(file), path.join(sourceRoot, 'components', 'static-text')).split(path.sep).join('/');
        const specifier = importPath.startsWith('.') ? importPath : `./${importPath}`;
        const lastImport = [...sourceFile.statements].reverse().find(ts.isImportDeclaration);
        const insertAt = lastImport ? lastImport.end : 0;
        edits.push({
          start: insertAt,
          end: insertAt,
          text: `${insertAt === 0 ? '' : '\n'}import { StaticText } from '${specifier}';\n`,
        });
      }
    }

    if (!edits.length) continue;
    let updated = sourceText;
    for (const edit of edits.sort((left, right) => right.start - left.start || right.end - left.end)) {
      updated = `${updated.slice(0, edit.start)}${edit.text}${updated.slice(edit.end)}`;
    }
    if (updated !== sourceText) {
      changedFiles += 1;
      editsByFile.push({ file, updated });
    }
  }

  if (write) {
    for (const { file, updated } of editsByFile) fs.writeFileSync(file, updated, 'utf8');
  }
  console.log(`${write ? 'Updated' : 'Would update'} ${changedFiles} files: ${textNodes} static text nodes and ${attributes} localized attributes.`);
} finally {
  api.close();
}
