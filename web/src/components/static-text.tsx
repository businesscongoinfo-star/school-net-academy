import { useLanguage, translate } from '../lib/language';

/**
 * Renders and translates text authored in the interface. Use this only for
 * literals shipped with the application; API-provided school and user content
 * must remain untouched.
 */
export function StaticText({ source, values }: { source: string; values?: Readonly<Record<string, string | number>> }) {
  const language = useLanguage();
  const leading = source.match(/^\s*/)?.[0] ?? '';
  const trailing = source.match(/\s*$/)?.[0] ?? '';
  const content = source.slice(leading.length, source.length - trailing.length || undefined);
  if (!content) return source;
  return `${leading}${translate(language, content, values)}${trailing}`;
}
