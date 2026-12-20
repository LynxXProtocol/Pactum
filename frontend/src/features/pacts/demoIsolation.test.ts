import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';

const FEATURE_DIR = import.meta.dirname;

// The demo must remain isolated even when other Pacts features use APIs.
// Follow local imports and re-exports from the demo entry points.
function readFeatureSources(): Array<{ name: string; content: string }> {
  const pending = ['PactsDemoMode.tsx', 'PactsDemoMode.css', 'demoEngine.ts', 'demoAgreements.ts']
    .map((name) => resolve(FEATURE_DIR, name));
  const seen = new Set<string>();
  const sources: Array<{ name: string; content: string }> = [];
  const sourceRoot = resolve(FEATURE_DIR, '../..');
  while (pending.length) {
    const file = pending.pop()!;
    if (seen.has(file)) continue;
    const localPath = relative(sourceRoot, file);
    if (localPath.startsWith('..')) throw new Error('Demo import leaves frontend source: ' + file);
    seen.add(file);
    const content = readFileSync(file, 'utf8');
    sources.push({ name: relative(FEATURE_DIR, file), content });
    const imports = /(?:\bfrom\s*|\bimport\s*(?:\(\s*)?)['"]([^'"]+)['"]/g;
    for (const match of content.matchAll(imports)) {
      const specifier = match[1];
      if (!specifier.startsWith('.')) continue;
      const base = resolve(dirname(file), specifier);
      const candidates = [base, base + '.ts', base + '.tsx', base + '.css',
        base.replace(/\.js$/, '.ts'), resolve(base, 'index.ts'), resolve(base, 'index.tsx')];
      const dependency = candidates.find((candidate) => existsSync(candidate) && statSync(candidate).isFile());
      if (!dependency) throw new Error('Unresolved demo import: ' + specifier);
      pending.push(dependency);
    }
  }
  return sources;
}

describe('Payment Pacts demo isolation', () => {
  const sources = readFeatureSources();

  it('reads the demo feature source files', () => {
    expect(sources.map((source) => source.name)).toEqual(
      expect.arrayContaining(['demoAgreements.ts', 'demoEngine.ts', 'PactsDemoMode.tsx']),
    );
  });

  it('never imports wallet, Soroban, API, or Stellar modules', () => {
    const forbiddenImport = /from\s+['"][^'"]*(soroban|wallet|lib\/api|stellar|WalletContext)[^'"]*['"]/i;
    for (const source of sources) {
      expect(source.content, source.name).not.toMatch(forbiddenImport);
    }
  });

  it('never calls fetch, signs, or submits transactions', () => {
    const forbiddenCall = /\b(fetch|signTransaction|submitTransaction|sendTransaction|submitAttest|submitDispute|submitResolve|submitCreateCommitment)\s*\(/;
    for (const source of sources) {
      expect(source.content, source.name).not.toMatch(forbiddenCall);
    }
  });

  it('keeps the simulated marker and accessible state hooks in the component', () => {
    const component = sources.find((source) => source.name === 'PactsDemoMode.tsx')?.content ?? '';
    expect(component).toContain('data-demo-mode="simulated"');
    expect(component).toContain('role="alert"');
    expect(component).toContain('aria-live="polite"');
    expect(component).toContain('aria-current');
  });

  it('includes a narrow-screen layout rule', () => {
    const css = sources.find((source) => source.name === 'PactsDemoMode.css')?.content ?? '';
    expect(css).toMatch(/@media\s*\(max-width:\s*760px\)/);
    expect(css).toContain('grid-template-columns: minmax(0, 1fr)');
  });
});
