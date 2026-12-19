import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const FEATURE_DIR = import.meta.dirname;

function readFeatureSources(): Array<{ name: string; content: string }> {
  return readdirSync(FEATURE_DIR)
    .filter((name) => /\.(ts|tsx|css)$/.test(name) && !/\.(test|spec)\.(ts|tsx)$/.test(name))
    .map((name) => ({
      name,
      content: readFileSync(join(FEATURE_DIR, name), 'utf8'),
    }));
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
