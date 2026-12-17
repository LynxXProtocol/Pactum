import { expect } from 'vitest';
import { Keypair } from '@stellar/stellar-sdk';
import {
  AuthorityError,
  AuthorityStore,
  DeterministicPasskeyProvider,
  FixtureAuthorityChain,
  InMemoryAuthorityPersistence,
  type FixtureAuthorityChainOptions,
} from '../src/index';

export function newAccount(): string {
  return Keypair.random().publicKey();
}

export interface Harness {
  store: AuthorityStore;
  provider: DeterministicPasskeyProvider;
  persistence: InMemoryAuthorityPersistence;
  chain: FixtureAuthorityChain;
}

export interface HarnessOptions {
  recoveryThreshold?: number;
  chainOptions?: FixtureAuthorityChainOptions;
  /** Set false to run without any chain adapter (local-only authority). */
  withChain?: boolean;
}

export function createHarness(options: HarnessOptions = {}): Harness {
  const provider = new DeterministicPasskeyProvider();
  const persistence = new InMemoryAuthorityPersistence();
  const chain = new FixtureAuthorityChain(options.chainOptions);
  let tick = 1_700_000_000_000;
  const store = new AuthorityStore({
    provider,
    persistence,
    chain: options.withChain === false ? undefined : chain,
    now: () => {
      tick += 1_000;
      return tick;
    },
    defaultRecoveryThreshold: options.recoveryThreshold,
  });
  return { store, provider, persistence, chain };
}

/** Assert that a call rejects with a specific `AuthorityError` code. */
export async function expectAuthorityCode(
  promise: Promise<unknown>,
  code: string,
): Promise<AuthorityError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(AuthorityError);
    expect((error as AuthorityError).code).toBe(code);
    return error as AuthorityError;
  }
  throw new Error(`Expected AuthorityError("${code}") but the call resolved successfully.`);
}

/**
 * Bootstrap an account with one credential and return the harness plus the
 * account address and credential id — the common setup for most tests.
 */
export async function bootstrapAccount(
  harness: Harness,
  options: { seed?: string; label?: string } = {},
): Promise<{ account: string; credentialId: string }> {
  const account = newAccount();
  const result = await harness.store.enroll({
    account,
    operationId: 'op-bootstrap',
    nonce: 1,
    label: options.label ?? 'Work laptop',
    seed: options.seed ?? 'device-bootstrap',
  });
  return { account, credentialId: result.authority.credentials[0]!.id };
}
