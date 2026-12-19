#!/usr/bin/env node
import assert from 'node:assert/strict';
import { transformStaticUiI18n } from './static-ui-i18n-plugin.mjs';

const root = '/workspace/web/src';
const source = `import React from 'react';
export function Sample({ schoolName }: { schoolName: string }) {
  return <main>
    <h1>Ajouter un parent</h1>
    <Field label="Nom du responsable" hint={"Saisissez le nom."} />
    <Modal title="Nouvelle fenêtre" description="Détail de la demande" />
    <Drawer label="Dossier élève" />
    <ConfirmDialog title="Confirmer la suppression ?" confirmLabel="Confirmer" />
    <input aria-label="Adresse e-mail" placeholder="nom@exemple.cg" />
    <p>{schoolName}</p>
    <pre><code>const value = 1;</code></pre>
  </main>;
}`;
const transformed = transformStaticUiI18n(source, '/workspace/web/src/pages/Sample.tsx', root);
assert.ok(transformed, 'un fichier TSX dans src doit être inspecté');
assert.match(transformed, /import \{ StaticText as __SnaStaticText \} from "\.\.\/components\/static-text";/);
assert.match(transformed, /source=\{"Ajouter un parent"\}/);
assert.match(transformed, /label=\{<__SnaStaticText source=\{"Nom du responsable"\} \/>\}/);
assert.match(transformed, /hint=\{<__SnaStaticText source=\{"Saisissez le nom\."\} \/>\}/);
assert.match(transformed, /title=\{<__SnaStaticText source=\{"Nouvelle fenêtre"\} \/>\}/);
assert.match(transformed, /label=\{<__SnaStaticText source=\{"Dossier élève"\} \/>\}/);
assert.match(transformed, /confirmLabel=\{<__SnaStaticText source=\{"Confirmer"\} \/>\}/);
assert.match(transformed, /data-sna-i18n-aria-label="Adresse e-mail"/);
assert.match(transformed, /data-sna-i18n-placeholder="nom@exemple\.cg"/);
assert.match(transformed, /<p>\{schoolName\}<\/p>/, 'le contenu dynamique fourni par un parent React reste intact');
assert.match(transformed, /<pre><code>const value = 1;<\/code><\/pre>/, 'les exemples de code ne sont pas traduits');
assert.equal(transformStaticUiI18n(source, '/workspace/web/lib/other.tsx', root), null,
  'les fichiers hors du code source de l’application ne sont pas traités');
assert.equal(transformStaticUiI18n(source, '/workspace/web/src/components/static-text.tsx', root), null,
  'le composant de traduction ne se transforme pas lui-même');
const declarationSource = 'export declare function helper(): void;';
assert.equal(transformStaticUiI18n(declarationSource, '/workspace/web/src/types.d.ts', root), null,
  'les fichiers de déclaration TypeScript restent inchangés');

console.log('✓ i18n statique : JSX, libellés, attributs accessibles et texte dynamique protégés.');
