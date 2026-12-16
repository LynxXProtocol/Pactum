import { defineConfig } from 'tsup';

/**
 * The settlement package is server-side only: digests use node:crypto so the
 * hash of a delivery artifact is the same one a verifier recomputes on the
 * backend. There is deliberately no browser build.
 */
export default defineConfig({
  entry: ['src/index.ts'],
  platform: 'node',
  target: 'node20',
  format: ['cjs', 'esm'],
  outDir: 'dist',
  clean: true,
  dts: true,
  sourcemap: true,
  splitting: false,
  treeshake: true,
  outExtension({ format }) {
    return { js: format === 'cjs' ? '.cjs' : '.mjs' };
  },
});
