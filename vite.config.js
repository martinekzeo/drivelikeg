import { defineConfig } from 'vite';

// base './' so the build works on GitHub Pages under /<repo>/
export default defineConfig({
  base: './',
  build: { target: 'es2022', chunkSizeWarningLimit: 1500 },
  server: { port: 5173 },
});
