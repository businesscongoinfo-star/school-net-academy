import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// DEMO=1 : build statique autonome (GitHub Pages) publié dans ../docs.
const demo = process.env.DEMO === '1';

export default defineConfig({
  plugins: [react()],
  base: demo ? './' : '/',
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
    outDir: demo ? '../docs' : 'dist',
    emptyOutDir: true,
    rollupOptions: {
      output: {
        /**
         * Découpage des dépendances : le socle (React, routeur, requêtes) change
         * rarement, il reste donc en cache longtemps, tandis que les pages et les
         * graphiques continuent d'être chargés à la demande.
         */
        manualChunks(id: string) {
          if (!id.includes('node_modules')) return undefined;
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
