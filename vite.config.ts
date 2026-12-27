import path from 'path';
import { defineConfig } from 'vite';
import { nodePolyfills } from 'vite-plugin-node-polyfills';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';

// Heavy, rarely-needed libraries get their own chunks so they can be cached
// independently and loaded lazily where the importing code is lazy.
const VENDOR_CHUNKS: Record<string, string[]> = {
  react: ['react', 'react-dom', 'scheduler'],
  radix: ['radix-ui', '@radix-ui', '@floating-ui', 'react-remove-scroll', 'aria-hidden'],
  charts: ['chart.js', 'react-chartjs-2'],
  openapi: ['@apidevtools/swagger-parser'],
  curl: ['curlconverter', 'web-tree-sitter'],
  snippet: ['httpsnippet'],
  diff: ['diff', 'react-diff-view'],
};

export default defineConfig({
  plugins: [
    tailwindcss(),
    // Tests run in Node: polyfilling node:* there would break the CLI tests.
    !process.env.VITEST && nodePolyfills(),
    // Installable, offline-capable app shell. Updates are offered, not forced
    // (registerType: 'prompt'), so an in-progress request or bulk run is never reloaded away.
    VitePWA({
      registerType: 'prompt',
      injectRegister: false,
      includeAssets: ['favicon.ico', 'favicon.svg', 'apple-touch-icon.png'],
      manifest: {
        name: 'SmartReq',
        short_name: 'SmartReq',
        description: 'API client for single requests, data-driven bulk runs, request flows and endpoint discovery.',
        theme_color: '#171719',
        background_color: '#111113',
        display: 'standalone',
        start_url: '/',
        scope: '/',
        icons: [
          { src: 'pwa-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'pwa-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'pwa-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        // Precache the app shell and every lazy chunk so all modes work offline.
        globPatterns: ['**/*.{js,css,html,svg,png,woff2}'],
        maximumFileSizeToCacheInBytes: 3 * 1024 * 1024,
        navigateFallback: 'index.html',
        navigateFallbackDenylist: [/^\/robots\.txt$/, /^\/sitemap\.xml$/],
        cleanupOutdatedCaches: true,
        runtimeCaching: [
          {
            // tree-sitter grammars (cURL import) are large and rarely needed: cache on first use.
            urlPattern: ({ url, sameOrigin }) => sameOrigin && url.pathname.endsWith('.wasm'),
            handler: 'CacheFirst',
            options: { cacheName: 'smartreq-wasm', expiration: { maxEntries: 4 } },
          },
        ],
        // API calls go to the user's own hosts and are never intercepted or cached.
      },
    }),
  ],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, '.'),
    },
  },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 900,
    rollupOptions: {
      onwarn(warning, warn) {
        // framer-motion ships "use client" directives that are meaningless in a SPA bundle.
        if (warning.code === 'MODULE_LEVEL_DIRECTIVE') return;
        // Follow-on of the same directive in vendored shadcn files: Rollup can't map it to a source line.
        if (warning.code === 'SOURCEMAP_ERROR' && warning.id?.includes('/components/shadcn/')) return;
        warn(warning);
      },
      output: {
        manualChunks(id) {
          // Rollup's CommonJS interop helpers and the Node polyfills are shared by
          // several lazy chunks; left alone they land in whichever chunk used them
          // first (curl), which then gets pulled into the initial load.
          if (id.includes('commonjsHelpers') || /node_modules\/(vite-plugin-node-polyfills|buffer|process|path-browserify|base64-js|ieee754)\//.test(id)) {
            return 'shims';
          }
          if (!id.includes('node_modules')) return undefined;
          for (const [chunk, pkgs] of Object.entries(VENDOR_CHUNKS)) {
            if (pkgs.some((p) => id.includes(`/node_modules/${p}/`))) return chunk;
          }
          return undefined;
        },
      },
    },
  },
  test: {
    // Agent worktrees under .claude/ hold full copies of the repo; never collect their tests.
    exclude: ['**/node_modules/**', '**/dist/**', '.claude/**', 'e2e/**'],
    // Vitest hands out empty stylesheets by default; the docs tests read this one.
    css: { include: [/engine\/docs\/assets/] },
  },
  optimizeDeps: {
    esbuildOptions: {
      target: 'es2022',
    },
  },
});
