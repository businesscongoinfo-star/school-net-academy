import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { staticUiI18nPlugin } from '../scripts/static-ui-i18n-plugin.mjs';

export default defineConfig({
  plugins: [staticUiI18nPlugin(), react()],
  base: '/',
  server: {
    host: '0.0.0.0',
    port: 5173,
    strictPort: true,
    allowedHosts: true,
    proxy: {
      '/api': { target: 'http://localhost:3000', changeOrigin: true },
    },
  },
  preview: { host: '0.0.0.0', port: 4173, allowedHosts: true },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    modulePreload: {
      // L'entrée HTML partagée ne doit pas télécharger d'avance les graphiques
      // du tableau de bord ni les bibliothèques PDF des rapports. Ces blocs
      // restent chargés par leur import de route, quand l'utilisateur en a besoin.
      resolveDependencies: (_filename, dependencies, { hostType }) => (
        hostType === 'html'
          ? dependencies.filter((dependency) => !/(?:^|\/)(?:charts|report-pdf)-[^/]+\.js$/.test(dependency))
          : dependencies
      ),
    },
    rollupOptions: {
      output: {
        /**
         * Découpage des dépendances : le socle (React, routeur, requêtes) change
         * rarement, il reste donc en cache longtemps, tandis que les pages et les
         * graphiques continuent d'être chargés à la demande.
         */
        manualChunks(id: string) {
          if (!id.includes('node_modules')) return undefined;
          if (/\/node_modules\/(jspdf|html2canvas|canvg|fast-png|fflate|pako|rgbcolor|stackblur-canvas|svg-pathdata|raf|core-js|regenerator-runtime)\//.test(id)) return 'report-pdf';
          if (id.includes('lucide-react')) return 'icons';
          if (id.includes('recharts') || id.includes('d3-') || id.includes('victory')) return 'charts';
          if (id.includes('@tanstack')) return 'query';
          if (id.includes('react-router') || id.includes('react-dom') || id.includes('/react/') || id.includes('scheduler')) return 'react';
          return 'vendor';
        },
      },
    },
  },
});
