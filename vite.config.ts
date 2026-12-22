import { defineConfig } from 'vite';

export default defineConfig({
  // Relative asset paths, so the build works at any address, including a GitHub Pages project page.
  base: './',
  // The map library's worker is an ES module.
  worker: { format: 'es' },
});
