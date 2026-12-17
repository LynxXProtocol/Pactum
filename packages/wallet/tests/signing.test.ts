import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  DEFAULT_WALLET_ENVIRONMENT,
  WalletSigningError,
  WalletSigningGuard,
  detectWalletEnvironment,
  explainWalletMethod,
  getSigningFallbacks,
  getWalletCapabilities,
  isWalletSigningError,
  type SigningDependencies,
  type SigningRequest,
  type TransactionSigner,
  type WalletEnvironment,
} from '../src/index.ts';

const TESTNET_PASSPHRASE = 'Test SDF Network ; September 2015';
const SIGNER = 'GBUSPACRAZBIXDMCLR6QH7JPWRFLYY3IS6ML3SGZGKUM3Y5HJ2WIUSTG';
const OTHER_SIGNER = 'GCIJTYRKCNRIP3ZIBLIBWIUS4BF3KP6YNEAO72KQY7TKEFQHCEQG7RKQ';
const UNSIGNED_XDR = 'AAAAAgAAAABfixture-unsigned-envelope';
const SIGNED_XDR = 'AAAAAgAAAABfixture-signed-envelope';
const HASH = 'a'.repeat(64);
const OTHER_HASH = 'b'.repeat(64);

const DESKTOP_ENV: WalletEnvironment = {
  isMobile: false,
  hasWebUSB: true,
  hasWebBluetooth: false,
  hasFreighterExtension: true,
  socialLoginConfigured: true,
};

const MOBILE_ENV: WalletEnvironment = {
  isMobile: true,
  hasWebUSB: false,
  hasWebBluetooth: false,
  hasFreighterExtension: false,
  socialLoginConfigured: true,
};

function makeRequest(overrides: Partial<SigningRequest> = {}): SigningRequest {
  return {
    intentId: 'intent-fixture-0001',
    provider: 'freighter',
    signerAddress: SIGNER,
    networkPassphrase: TESTNET_PASSPHRASE,
    unsignedXdr: UNSIGNED_XDR,
    canonicalHash: HASH,
    ...overrides,
  };
}

interface HarnessOptions {
  readonly signer?: TransactionSigner;
  readonly fingerprint?: SigningDependencies['fingerprintTransaction'];
  readonly verify?: SigningDependencies['verifySignedTransaction'];
  readonly environment?: WalletEnvironment;
}

function makeHarness(options: HarnessOptions = {}) {
  let calls = 0;
  const defaultSigner: TransactionSigner = {
    async signTransaction({ signerAddress }) {
      calls += 1;
      return { signedXdr: SIGNED_XDR, signerAddress };
    },
  };
  const signer = options.signer ?? defaultSigner;
  const wrappedSigner: TransactionSigner = {
    async signTransaction(input) {
      if (options.signer) calls += 1;
      return signer.signTransaction(input);
    },
  };
  const deps: SigningDependencies = {
    expectedNetworkPassphrase: TESTNET_PASSPHRASE,
    signers: { freighter: wrappedSigner, albedo: wrappedSigner, ledger: wrappedSigner },
    fingerprintTransaction: options.fingerprint ?? (() => HASH),
    verifySignedTransaction:
      options.verify ??
      (({ expectedHash }) => ({
        canonicalHash: expectedHash,
        signerMatches: true,
        signatureValid: true,
      })),
  };
  const guard = new WalletSigningGuard(deps, options.environment ?? DESKTOP_ENV);
  return {
    guard,
    getCalls: () => calls,
  };
}

describe('wallet capabilities and fallbacks', () => {
  it('declares transaction signing for every supported provider', () => {
    assert.equal(getWalletCapabilities('freighter').transaction, true);
    assert.equal(getWalletCapabilities('albedo').transaction, true);
    assert.equal(getWalletCapabilities('ledger').transaction, true);
    assert.equal(getWalletCapabilities('web3auth').transaction, true);
  });

  it('explains unsupported auth-entry signing with an explicit desktop fallback', () => {
    const explanation = explainWalletMethod('albedo', 'authEntry', MOBILE_ENV);
    assert.equal(explanation.supported, false);
    assert.equal(explanation.code, 'UNSUPPORTED_METHOD');
    assert.deepEqual(explanation.fallbacks, []);
    assert.match(explanation.message, /Albedo cannot sign authEntry/);
    assert.match(explanation.actions[0] ?? '', /desktop browser with Freighter/);
    assert.match(explanation.actions.at(-1) ?? '', /never switches signer identity/);
  });

  it('offers explicit mobile fallbacks when Ledger has no transport or Freighter is unavailable', () => {
    assert.deepEqual(getSigningFallbacks('ledger', 'transaction', MOBILE_ENV), [
      'albedo',
      'web3auth',
    ]);
    const ledger = explainWalletMethod('ledger', 'transaction', MOBILE_ENV);
    assert.equal(ledger.code, 'PROVIDER_UNAVAILABLE');
    assert.deepEqual(ledger.fallbacks, ['albedo', 'web3auth']);
    assert.match(ledger.message, /not available in this environment/);

    const freighter = explainWalletMethod('freighter', 'transaction', MOBILE_ENV);
    assert.equal(freighter.code, 'PROVIDER_UNAVAILABLE');
    assert.deepEqual(freighter.fallbacks, ['albedo', 'web3auth']);
  });

  it('explains unsupported message signing on Ledger without a dead end', () => {
    const explanation = explainWalletMethod('ledger', 'message', DESKTOP_ENV);
    assert.equal(explanation.code, 'UNSUPPORTED_METHOD');
    assert.deepEqual(explanation.fallbacks, ['freighter', 'albedo']);
    assert.match(explanation.actions[0] ?? '', /Reconnect explicitly with Freighter or Albedo/);
  });

  it('detects defaults safely outside a browser and accepts overrides', () => {
    const detected = detectWalletEnvironment({
      isMobile: true,
      hasWebUSB: false,
      socialLoginConfigured: true,
    });
    assert.equal(detected.isMobile, true);
    assert.equal(detected.hasWebUSB, false);
    assert.equal(detected.socialLoginConfigured, true);
    assert.equal(DEFAULT_WALLET_ENVIRONMENT.socialLoginConfigured, false);
  });
});

describe('WalletSigningGuard', () => {
  it('signs a canonical transaction after verifying the displayed hash', async () => {
    const verified: string[] = [];
    const harness = makeHarness({
      verify: ({ expectedHash }) => {
        verified.push(expectedHash);
        return { canonicalHash: expectedHash, signerMatches: true, signatureValid: true };
      },
    });
    const outcome = await harness.guard.sign(makeRequest());
    assert.equal(outcome.signedXdr, SIGNED_XDR);
    assert.equal(outcome.reused, false);
    assert.equal(outcome.attempts, 1);
    assert.equal(harness.getCalls(), 1);
    assert.deepEqual(verified, [HASH]);
    assert.equal(harness.guard.getAttempt('intent-fixture-0001')?.status, 'signed');
  });

  it('blocks signing before prompt when the canonical transaction changed', async () => {
    const harness = makeHarness({
      fingerprint: () => OTHER_HASH,
    });
    await assert.rejects(harness.guard.sign(makeRequest()), (error: unknown) => {
      assert.equal(isWalletSigningError(error), true);
      const signingError = error as WalletSigningError;
      assert.equal(signingError.code, 'INTENT_MISMATCH');
      assert.equal(signingError.details.actualHash, OTHER_HASH);
      return true;
    });
    assert.equal(harness.getCalls(), 0);
    assert.equal(harness.guard.getAttempt('intent-fixture-0001')?.status, 'failed');
  });

  it('blocks network mismatch before prompting the provider', async () => {
    const harness = makeHarness();
    await assert.rejects(
      harness.guard.sign(
        makeRequest({ networkPassphrase: 'Public Global Stellar Network ; September 2015' }),
      ),
      (error: unknown) => {
        assert.equal((error as WalletSigningError).code, 'NETWORK_MISMATCH');
        return true;
      },
    );
    assert.equal(harness.getCalls(), 0);
  });

  it('allows retrying the same intent after user rejection', async () => {
    let attempt = 0;
    const rejectingThenSigning: TransactionSigner = {
      async signTransaction({ signerAddress }) {
        attempt += 1;
        if (attempt === 1) {
          throw new Error('User rejected the request in Freighter');
        }
        return { signedXdr: SIGNED_XDR, signerAddress };
      },
    };
    const harness = makeHarness({ signer: rejectingThenSigning });
    await assert.rejects(
      harness.guard.sign(makeRequest()),
      (error: unknown) => (error as WalletSigningError).code === 'USER_REJECTED',
    );
    assert.equal(harness.guard.getAttempt('intent-fixture-0001')?.attempts, 1);
    assert.equal(harness.guard.getAttempt('intent-fixture-0001')?.poisoned, false);

    const retried = await harness.guard.sign(makeRequest());
    assert.equal(retried.signedXdr, SIGNED_XDR);
    assert.equal(retried.attempts, 2);
    assert.equal(harness.getCalls(), 2);
  });

  it('reuses a verified signature for duplicate calls without prompting twice', async () => {
    const harness = makeHarness();
    const first = await harness.guard.sign(makeRequest());
    const duplicate = await harness.guard.sign(makeRequest());
    assert.equal(first.reused, false);
    assert.equal(duplicate.reused, true);
    assert.equal(duplicate.signedXdr, SIGNED_XDR);
    assert.equal(duplicate.attempts, 1);
    assert.equal(harness.getCalls(), 1);
  });

  it('rejects concurrent duplicate signing while a prompt is open', async () => {
    let release: (() => void) | null = null;
    const waiting = new Promise<void>((resolve) => {
      release = resolve;
    });
    const slowSigner: TransactionSigner = {
      async signTransaction({ signerAddress }) {
        await waiting;
        return { signedXdr: SIGNED_XDR, signerAddress };
      },
    };
    const harness = makeHarness({ signer: slowSigner });
    const first = harness.guard.sign(makeRequest());
    await assert.rejects(harness.guard.sign(makeRequest()), (error: unknown) => {
      assert.equal((error as WalletSigningError).code, 'DUPLICATE_SIGNING');
      return true;
    });
    release?.();
    const outcome = await first;
    assert.equal(outcome.signedXdr, SIGNED_XDR);
  });

  it('rejects reuse of an intent id for a different transaction or signer', async () => {
    const harness = makeHarness();
    await harness.guard.sign(makeRequest());
    await assert.rejects(
      harness.guard.sign(makeRequest({ canonicalHash: OTHER_HASH })),
      (error: unknown) => (error as WalletSigningError).code === 'STALE_TRANSACTION',
    );
    await assert.rejects(
      harness.guard.sign(
        makeRequest({
          intentId: 'intent-fixture-0002',
          signerAddress: OTHER_SIGNER,
        }),
      ).then(() => {
        // First call with a fresh intent succeeds, then reuse it with the other signer.
        return harness.guard.sign(
          makeRequest({
            intentId: 'intent-fixture-0002',
            signerAddress: SIGNER,
          }),
        );
      }),
      (error: unknown) => (error as WalletSigningError).code === 'STALE_TRANSACTION',
    );
  });

  it('rejects a provider response from a different signer and poisons the intent', async () => {
    const wrongSigner: TransactionSigner = {
      async signTransaction() {
        return { signedXdr: SIGNED_XDR, signerAddress: OTHER_SIGNER };
      },
    };
    const harness = makeHarness({ signer: wrongSigner });
    await assert.rejects(
      harness.guard.sign(makeRequest()),
      (error: unknown) => (error as WalletSigningError).code === 'SIGNER_MISMATCH',
    );
    await assert.rejects(
      harness.guard.sign(makeRequest()),
      (error: unknown) => (error as WalletSigningError).code === 'STALE_TRANSACTION',
    );
  });

  it('rejects a signed transaction whose canonical hash differs from the displayed intent', async () => {
    const harness = makeHarness({
      verify: () => ({
        canonicalHash: OTHER_HASH,
        signerMatches: true,
        signatureValid: true,
      }),
    });
    await assert.rejects(harness.guard.sign(makeRequest()), (error: unknown) => {
      const signingError = error as WalletSigningError;
      assert.equal(signingError.code, 'INTENT_MISMATCH');
      assert.equal(signingError.details.actualHash, OTHER_HASH);
      return true;
    });
    assert.equal(harness.guard.getAttempt('intent-fixture-0001')?.poisoned, true);
  });

  it('rejects a signed transaction with an invalid signature', async () => {
    const harness = makeHarness({
      verify: ({ expectedHash }) => ({
        canonicalHash: expectedHash,
        signerMatches: true,
        signatureValid: false,
      }),
    });
    await assert.rejects(
      harness.guard.sign(makeRequest()),
      (error: unknown) => (error as WalletSigningError).code === 'INVALID_SIGNATURE',
    );
  });

  it('fails closed for unsupported runtime providers without exposing secrets', async () => {
    const harness = makeHarness();
    await assert.rejects(
      harness.guard.sign(
        makeRequest({ provider: 'unknown' as SigningRequest['provider'] }),
      ),
      (error: unknown) => {
        const signingError = error as WalletSigningError;
        assert.equal(signingError.code, 'UNSUPPORTED_PROVIDER');
        const serialized = JSON.stringify(signingError.toJSON());
        assert.doesNotMatch(serialized, /secret|seed|signedXdr|unsignedXdr/i);
        return true;
      },
    );
  });
});
