/** Texte JSX : décodage des entités HTML et normalisation des espaces, comme le rendu React. */
export function decodeEntities(value) {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_match, decimal) => String.fromCodePoint(Number(decimal)))
    .replace(/&#x([\da-f]+);/gi, (_match, hex) => String.fromCodePoint(Number.parseInt(hex, 16)));
}

export function normalizeJsxText(raw) {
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
