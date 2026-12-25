import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';

/**
 * Serves files inside public/models directly from disk in dev mode so newly added or renamed
 * GLB assets (e.g. player.glb, rig.glb) are immediately available even when watch.ignored
 * skips public/models to avoid Windows EBUSY file-copy locks.
 */
function livePublicModelsPlugin(): Plugin {
  const modelsDir = path.resolve(__dirname, 'public/models');
  return {
    name: 'live-public-models',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const rawUrl = (req.url ?? '').split('?')[0];
        if (!rawUrl.startsWith('/models/') || !rawUrl.toLowerCase().endsWith('.glb')) {
          next();
          return;
        }
        const fileName = path.basename(decodeURIComponent(rawUrl));
        const fullPath = path.join(modelsDir, fileName);
        if (!fs.existsSync(fullPath)) {
          res.statusCode = 404;
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          res.end(`Model not found: ${rawUrl}`);
          return;
        }
        const stat = fs.statSync(fullPath);
        res.statusCode = 200;
        res.setHeader('Content-Type', 'model/gltf-binary');
        res.setHeader('Content-Length', String(stat.size));
        res.setHeader('Cache-Control', 'no-cache');
        if (req.method === 'HEAD') {
          res.end();
          return;
        }
        fs.createReadStream(fullPath).pipe(res);
      });
    },
  };
}

export default defineConfig({
  plugins: [livePublicModelsPlugin()],
  server: {
    port: 5173,
    open: false,
    watch: {
      // Avoid Windows EBUSY crashes when copying large binary GLB models into public/models
      ignored: ['**/public/models/**'],
    },
  },
  build: {
    target: 'es2022',
    sourcemap: true,
  },
});
