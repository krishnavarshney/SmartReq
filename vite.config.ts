import path from 'path';
import { defineConfig } from 'vite';
import { nodePolyfills } from 'vite-plugin-node-polyfills';
import tailwindcss from '@tailwindcss/vite';

// Heavy, rarely-needed libraries get their own chunks so they can be cached
// independently and loaded lazily where the importing code is lazy.
const VENDOR_CHUNKS: Record<string, string[]> = {
  react: ['react', 'react-dom', 'scheduler'],
  radix: ['radix-ui', '@radix-ui', '@floating-ui', 'react-remove-scroll', 'aria-hidden'],
  charts: ['chart.js', 'react-chartjs-2'],
  genai: ['@google/genai'],
  openapi: ['@apidevtools/swagger-parser'],
  curl: ['curlconverter', 'web-tree-sitter'],
  snippet: ['httpsnippet'],
  diff: ['diff', 'react-diff-view'],
};

export default defineConfig({
  plugins: [tailwindcss(), nodePolyfills()],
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
  optimizeDeps: {
    esbuildOptions: {
      target: 'es2022',
    },
  },
});
