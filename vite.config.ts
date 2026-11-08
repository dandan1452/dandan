import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {defineConfig, Plugin} from 'vite';

const projectRootDir = fileURLToPath(new URL('.', import.meta.url));

function pwaPrecacheManifestPlugin(): Plugin {
  let outDir = 'dist';

  function walkFiles(dir: string, rootDir: string, collected: string[] = []): string[] {
    if (!fs.existsSync(dir)) return collected;
    const entries = fs.readdirSync(dir, {withFileTypes: true});
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walkFiles(fullPath, rootDir, collected);
      } else if (entry.isFile()) {
        const rel = path.relative(rootDir, fullPath).replace(/\\/g, '/');
        if (rel !== 'sw.js') {
          collected.push(`/${rel}`);
        }
      }
    }
    return collected;
  }

  return {
    name: 'pwa-precache-manifest-inject',
    configResolved(resolvedConfig) {
      outDir = path.resolve(resolvedConfig.root, resolvedConfig.build.outDir);
    },
    closeBundle() {
      const swPath = path.join(outDir, 'sw.js');
      if (!fs.existsSync(swPath)) return;

      const scannedAssets = walkFiles(outDir, outDir);
      const uniqueSorted = Array.from(new Set(['/', ...scannedAssets])).sort();
      const serializedItems = uniqueSorted
        .map((item) => JSON.stringify(item))
        .join(', ');

      const rawSw = fs.readFileSync(swPath, 'utf8');
      const injectedSw = rawSw.replace(
        '/* __PRECACHE_MANIFEST__ */',
        serializedItems
      );
      fs.writeFileSync(swPath, injectedSw, 'utf8');
    },
  };
}

export default defineConfig(() => {
  return {
    base: './',
    plugins: [react(), tailwindcss(), pwaPrecacheManifestPlugin()],
    resolve: {
      alias: {
        '@': path.resolve(projectRootDir, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
