import { build } from 'vite';
await build({
  root: 'src/renderer',
  base: './',
  build: { outDir: '../../dist/renderer', emptyOutDir: true },
  logLevel: 'warn',
});
