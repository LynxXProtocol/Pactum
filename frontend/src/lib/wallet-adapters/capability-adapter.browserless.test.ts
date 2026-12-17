import { describe, expect, it } from 'vitest';
import { Networks } from '@stellar/stellar-sdk';

// Regression test (PACT-053): the wallet modules must import cleanly with no browser globals.
//
// `@albedo-link/intent` is a browser-only UMD bundle that throws at import time when there is
// no global object for it to attach to ("Cannot set properties of undefined (setting
// 'albedo')"). `src/lib/wallet.ts` used to `import albedo from '@albedo-link/intent'` at the
// top level, so merely importing the capability adapter (which imports `../wallet` for
// `PACTUM_NETWORK_PASSPHRASE`) crashed both the Node test runner and SSR. The SDK must load
// lazily, at the point of use only.
//
// This file deliberately does NOT mock '@albedo-link/intent': importing these modules without a
// browser is exactly the behaviour under test. Vitest's default environment is 'node', so
// `window`/`document` are absent here — matching the environment CI's `npm test` runs in.
describe('browser-less wallet import', () => {
  it('imports the capability adapter and wallet module with no global window', async () => {
    expect(typeof window).toBe('undefined');
    expect(typeof document).toBe('undefined');

    const wallet = await import('../wallet');
    const adapter = await import('./capability-adapter');

    // The capability boundary is fully usable without a browser.
    expect(adapter.getWalletCapabilities('freighter')).toEqual({
      transaction: true,
      authEntry: true,
      message: true,
    });
    expect(adapter.supportsWalletCapability('albedo', 'message')).toBe(false);
    expect(wallet.PACTUM_NETWORK_PASSPHRASE).toBe(Networks.TESTNET);
  });

  it('does not touch browser-only globals while importing', async () => {
    await import('../wallet');
    await import('./capability-adapter');

    expect((globalThis as Record<string, unknown>).albedo).toBeUndefined();
  });
});
