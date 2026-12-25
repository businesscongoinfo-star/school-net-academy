import * as ts from 'typescript/unstable/ast';

/** Valeur textuelle d'une expression TypeScript/JSX (chaîne ou modèle sans substitution). */
export function expressionString(node) {
  if (!node) return undefined;
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isJsxExpression(node) && node.expression && (ts.isStringLiteral(node.expression) || ts.isNoSubstitutionTemplateLiteral(node.expression))) {
    return node.expression.text;
  }
  return undefined;
}
