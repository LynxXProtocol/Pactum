import { defineConfig } from 'tsup';

/**
 * The domain package is platform-neutral: it holds only pure types,
 * validators, adapters and deterministic fixtures. It has no network,
 * database, wallet or filesystem assumptions so both backend and frontend
 * consumers can import the same contract.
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
