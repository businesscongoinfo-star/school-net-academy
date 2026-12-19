#!/usr/bin/env node
/** Contrôle que les gros modules réservés aux pages restent hors du chargement initial. */
import fs from 'node:fs';

const html = fs.readFileSync('web/dist/index.html', 'utf8');
const assets = fs.readdirSync('web/dist/assets');
const preloaded = [...html.matchAll(/<link\s+rel="modulepreload"[^>]*href="([^"]+)"/g)]
  .map((match) => match[1]);
const eagerHeavyChunks = preloaded.filter((asset) => /(?:^|\/)(?:charts|report-pdf)-[^/]+\.js(?:[?#]|$)/.test(asset));
const hasChartsChunk = assets.some((asset) => /^charts-[^/]+\.js$/.test(asset));
const hasPdfChunk = assets.some((asset) => /^report-pdf-[^/]+\.js$/.test(asset));

if (!hasChartsChunk || !hasPdfChunk) {
  throw new Error('Performance frontend : les graphiques et le PDF doivent rester découpés en chunks dédiés.');
}
if (eagerHeavyChunks.length) {
  throw new Error(`Performance frontend : gros chunks préchargés dès l’accueil : ${eagerHeavyChunks.join(', ')}`);
}

console.log(`✓ Performance frontend — ${preloaded.length} dépendance(s) initiale(s), graphiques et PDF chargés à la demande.`);
