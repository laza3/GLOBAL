import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

/** Génère dist/sw.js à partir du modèle, avec la liste exacte des fichiers du build à précacher (app utilisable après 1er chargement). */
function serviceWorkerPlugin(): Plugin {
  let outDir = '';
  return {
    name: 'tfpool-sw',
    apply: 'build',
    configResolved(c) {
      outDir = path.resolve(c.root, c.build.outDir);
    },
    closeBundle() {
      const walk = (d: string): string[] =>
        fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
      const files = walk(outDir)
        .map((f) => '/' + path.relative(outDir, f).split(path.sep).join('/'))
        .filter((f) => !['/sw.js', '/brand/logo-original.jpg'].includes(f) && !f.endsWith('.map') && !/inter-(cyrillic|greek|vietnamese)/.test(f));
      const tpl = fs.readFileSync(path.join(here, 'src/sw.template.js'), 'utf8');
      const build = Date.now().toString(36);
      const out = tpl.replace(/__PRECACHE__/g, JSON.stringify(files)).replace(/__BUILD_ID__/g, build);
      if (/__PRECACHE__|__BUILD_ID__/.test(out)) throw new Error('Service worker : marqueur non remplacé');
      fs.writeFileSync(path.join(outDir, 'sw.js'), out);
    },
  };
}

export default defineConfig({
  root: here,
  plugins: [react(), serviceWorkerPlugin()],
  resolve: {
    alias: {
      '@shared': path.resolve(here, '../shared'),
      '@': path.resolve(here, 'src'),
    },
  },
  server: {
    port: 5173,
    host: true,
    proxy: { '/api': { target: 'http://127.0.0.1:3000', changeOrigin: false } },
  },
  build: { outDir: 'dist', emptyOutDir: true, sourcemap: false, chunkSizeWarningLimit: 900 },
});
