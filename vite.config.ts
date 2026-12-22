import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

function createVersionManifestPlugin(buildId: string, builtAt: string): Plugin {
  const payload = `${JSON.stringify({ buildId, builtAt }, null, 2)}\n`;

  return {
    name: 'joneer-version-manifest',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const pathname = (req.url || '').split('?')[0];
        if (pathname === '/version.json') {
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
          res.end(payload);
          return;
        }
        next();
      });
    },
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'version.json',
        source: payload,
      });
    },
  };
}

// https://vitejs.dev/config/
export default defineConfig(() => {
  const builtAt = new Date().toISOString();
  const rawCommitSha = (
    process.env.SOURCE_COMMIT ||
    process.env.COOLIFY_GIT_COMMIT_SHA ||
    process.env.VITE_GIT_COMMIT_SHA ||
    process.env.VERCEL_GIT_COMMIT_SHA ||
    ''
  ).trim();
  const buildId = rawCommitSha.slice(0, 12) || builtAt;

  return {
    define: {
      __APP_BUILD_ID__: JSON.stringify(buildId),
      'import.meta.env.VITE_APP_BUILD_ID': JSON.stringify(buildId),
    },
    plugins: [
      react(),
      tailwindcss(),
      createVersionManifestPlugin(buildId, builtAt),
    ],
    server: {
      host: '0.0.0.0',
      port: 3000,
      allowedHosts: true,
      proxy: {
        '/api': {
          target: 'http://127.0.0.1:8000',
          changeOrigin: true,
        },
        '/media': {
          target: 'http://127.0.0.1:8000',
          changeOrigin: true,
        },
        '/manifest.webmanifest': {
          target: 'http://127.0.0.1:8000',
          changeOrigin: true,
          rewrite: () => '/api/manifest.webmanifest',
        },
      },
    },
  };
});
