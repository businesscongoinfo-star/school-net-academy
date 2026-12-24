import path from 'node:path';
import { parse } from '@babel/parser';

const COMPONENT_TEXT_PROPS = {
  Field: ['label', 'hint', 'error'],
  PageHeader: ['title', 'subtitle'],
  EmptyState: ['title', 'description'],
  SectionHead: ['title'],
  StatCard: ['label', 'foot'],
  Modal: ['title', 'description'],
  Drawer: ['label'],
  ConfirmDialog: ['title', 'description', 'confirmLabel'],
};
const LOCALIZED_ATTRIBUTES = ['placeholder', 'title', 'alt', 'aria-label', 'aria-description'];
const NON_UI_TAGS = new Set(['code', 'pre', 'script', 'style', 'StaticText', 'title']);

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

function tagName(node) {
  return node?.type === 'JSXIdentifier' ? node.name : null;
}

function staticString(node) {
  if (!node) return undefined;
  if (node.type === 'StringLiteral') return decodeEntities(node.value);
  if (node.type === 'TemplateLiteral' && node.expressions.length === 0) {
    return decodeEntities(node.quasis[0]?.value.cooked ?? node.quasis[0]?.value.raw ?? '');
  }
  if (node.type === 'JSXExpressionContainer') return staticString(node.expression);
  return undefined;
}

function findStaticTextImport(program) {
  for (const statement of program.body) {
    if (statement.type !== 'ImportDeclaration' || !String(statement.source.value).endsWith('/static-text')) continue;
    for (const specifier of statement.specifiers) {
      if (specifier.type === 'ImportSpecifier' && (specifier.imported.name ?? specifier.imported.value) === 'StaticText') {
        return specifier.local.name;
      }
    }
  }
  return null;
}

function addImportPosition(program, code) {
  const imports = program.body.filter((statement) => statement.type === 'ImportDeclaration');
  if (imports.length) return imports[imports.length - 1].end;
  return code.startsWith('#!') ? code.indexOf('\n') + 1 : 0;
}

function markerAttributeExists(openingElement, name) {
  return openingElement.attributes.some((attribute) => (
    attribute.type === 'JSXAttribute' && attribute.name.type === 'JSXIdentifier' && attribute.name.name === name
  ));
}

function expressionForStaticText(name, source) {
  return `{<${name} source={${JSON.stringify(source)}} />}`;
}

/**
 * Translate compile-time JSX text and literal labels only. Expressions and
 * content supplied by the API, a school, or a user are deliberately untouched.
 */
export function transformStaticUiI18n(code, id, sourceRoot) {
  const file = id.split('?')[0];
  if (!file.endsWith('.tsx') || file.endsWith(`${path.sep}components${path.sep}static-text.tsx`)) return null;
  if (/\.d\.tsx$/.test(file)) return null;
  if (!sourceRoot || !file.startsWith(`${sourceRoot}${path.sep}`)) return null;

  let ast;
  try {
    ast = parse(code, {
      sourceType: 'module',
      plugins: ['typescript', 'jsx'],
      errorRecovery: false,
    });
  } catch (error) {
    throw new Error(`Static UI i18n could not parse ${file}: ${error.message}`, { cause: error });
  }

  const edits = [];
  const program = ast.program;
  let needsStaticText = false;
  const existingImport = findStaticTextImport(program);
  let staticTextName = existingImport ?? '__SnaStaticText';
  while (!existingImport && new RegExp(`\\b${staticTextName}\\b`).test(code)) {
    staticTextName += '_';
  }

  function visit(node, parent, blockedTags = []) {
    if (!node || typeof node !== 'object') return;
    const currentBlockedTags = blockedTags;
    const jsxTag = node.type === 'JSXElement' ? tagName(node.openingElement?.name) : null;
    const descendantsBlocked = jsxTag && NON_UI_TAGS.has(jsxTag)
      ? [...currentBlockedTags, jsxTag]
      : currentBlockedTags;

    if (node.type === 'JSXText' && !blockedTags.length) {
      const source = normalizeJsxText(node.value);
      if (source.trim() && /[A-Za-zÀ-ÖØ-öø-ÿ]/u.test(source)) {
        edits.push({ start: node.start, end: node.end, text: expressionForStaticText(staticTextName, source) });
        needsStaticText = true;
      }
    }

    if (node.type === 'JSXAttribute' && parent?.type === 'JSXOpeningElement') {
      const name = node.name.type === 'JSXIdentifier' ? node.name.name : null;
      const tag = tagName(parent.name);
      const source = staticString(node.value);
      if (name && source !== undefined && COMPONENT_TEXT_PROPS[tag]?.includes(name)) {
        const replacement = expressionForStaticText(staticTextName, source.trim());
        edits.push({ start: node.value.start, end: node.value.end, text: replacement });
        needsStaticText = true;
      } else if (name && source !== undefined && LOCALIZED_ATTRIBUTES.includes(name)) {
        const marker = `data-sna-i18n-${name}`;
        if (!markerAttributeExists(parent, marker)) {
          edits.push({ start: node.end, end: node.end, text: ` ${marker}=${JSON.stringify(source.trim())}` });
        }
      }
    }

    for (const [key, value] of Object.entries(node)) {
      if (key === 'loc' || key === 'start' || key === 'end' || key === 'extra' || key === 'comments') continue;
      if (Array.isArray(value)) {
        for (const child of value) {
          if (child && typeof child === 'object' && typeof child.type === 'string') {
            visit(child, node, node.type === 'JSXElement' ? descendantsBlocked : blockedTags);
          }
        }
      } else if (value && typeof value === 'object' && typeof value.type === 'string') {
        visit(value, node, node.type === 'JSXElement' ? descendantsBlocked : blockedTags);
      }
    }
  }
  visit(program, null);

  if (!edits.length) return null;
  if (needsStaticText && !existingImport) {
    const relative = path.relative(path.dirname(file), path.join(sourceRoot, 'components', 'static-text'))
      .split(path.sep).join('/');
    const importPath = relative.startsWith('.') ? relative : `./${relative}`;
    const insertion = addImportPosition(program, code);
    edits.push({ start: insertion, end: insertion, text: `\nimport { StaticText as ${staticTextName} } from ${JSON.stringify(importPath)};` });
  }

  edits.sort((left, right) => left.start - right.start || left.end - right.end);
  let output = '';
  let cursor = 0;
  for (const edit of edits) {
    if (edit.start < cursor) throw new Error(`Overlapping static UI i18n edits in ${file}.`);
    output += code.slice(cursor, edit.start) + edit.text;
    cursor = edit.end;
  }
  output += code.slice(cursor);
  return output;
}

export function staticUiI18nPlugin() {
  let sourceRoot;
  return {
    name: 'school-net-static-ui-i18n',
    enforce: 'pre',
    configResolved(config) {
      sourceRoot = path.join(config.root, 'src');
    },
    transform(code, id) {
      return transformStaticUiI18n(code, id, sourceRoot);
    },
  };
}
