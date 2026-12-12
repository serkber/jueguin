import { defineConfig } from 'vite';

// COOP/COEP headers enable SharedArrayBuffer for multi-threaded Web Workers.
const crossOriginIsolation = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

export default defineConfig(({ mode }) => {
  // Compile-time debug directive: true in dev (or `vite build --mode debug`), false in production builds.
  // Rollup/esbuild dead-code eliminates every `if (__DEBUG__)` block and strips `#ifdef DEBUG` in WGSL!
  const isDebug = mode !== 'production';

  return {
    define: {
      __DEBUG__: JSON.stringify(isDebug),
    },
    server: { headers: crossOriginIsolation },
    preview: { headers: crossOriginIsolation },
    build: {
      rollupOptions: {
        input: isDebug
          ? { main: 'index.html', catalog: 'catalog.html', entities: 'entities.html' }
          : { main: 'index.html' },
      },
    },
  };
});
