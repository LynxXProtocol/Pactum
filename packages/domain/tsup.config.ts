import { defineConfig } from 'tsup';

/**
 * Platform-neutral build so @pactum/domain runs identically in Node (backend,
 * settlement, SDK) and browser (frontend, SDK browser bundle) without any
 * Node-only built-ins.
 */
export default defineConfig({
  entry: ['src/index.ts'],
  platform: 'neutral',
  target: 'es2022',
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
