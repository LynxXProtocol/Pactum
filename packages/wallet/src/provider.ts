/**
 * `PasskeyProvider` — the PACT-056 integration seam.
 *
 * PACT-056 ("reviewed credential provider integration") owns the concrete WebAuthn
 * / authenticator implementation. PACT-057 owns everything above that boundary:
 * the authority state machine, the enforcement boundary, replay safety, the audit
 * log, and recovery semantics.
 *
 * This module defines the agreed interface and ships `DeterministicPasskeyProvider`,
 * a deterministic fixture that stands in at the boundary. The fixture is *not* a
 * security boundary — it exists so the state machine can be exercised end-to-end
 * with realistic Ed25519 assertions until PACT-056 lands. Swapping in the real
 * provider must not require changing any caller of `AuthorityStore`.
 *
 * The interface deliberately mirrors WebAuthn's two verbs:
 *   - `enroll`  ~ `navigator.credentials.create()` (registration)
 *   - `assert`  ~ `navigator.credentials.get()`    (authentication)
 * Both issue a challenge the caller must have committed to *before* signing.
 */
import { Keypair } from '@stellar/stellar-sdk';
import { Buffer } from 'buffer';
import { AuthorityError } from './errors';
import { sha256, sha256Base64, utf8, toBase64 } from './crypto';
import type { CredentialIdentity, CredentialRole, SignedChallenge } from './types';

export interface PasskeyEnrollmentRequest {
  account: string;
  label: string;
  role: CredentialRole;
  /**
   * Fixture-only hint used to make enrollments reproducible. Real authenticators
   * ignore it (the key is generated inside the secure element).
   */
  seed?: string;
}

export interface PasskeyEnrollmentResult extends CredentialIdentity {
  label: string;
  role: CredentialRole;
}

export interface PasskeyAssertRequest {
  credentialId: string;
  /** Exact challenge bytes; the authenticator signs these and nothing else. */
  challenge: Uint8Array;
}

export interface PasskeyProvider {
  /** Diagnostic label, surfaced in logs. Must not contain secrets. */
  readonly kind: string;
  enroll(request: PasskeyEnrollmentRequest): Promise<PasskeyEnrollmentResult>;
  assert(request: PasskeyAssertRequest): Promise<SignedChallenge>;
}

export interface DeterministicPasskeyProviderOptions {
  /** Reproducible key material keyed by device label (fixtures/tests only). */
  labelSeeds?: Record<string, string>;
  /** When true every call fails, modelling an authenticator/provider outage. */
  unavailable?: boolean;
  /** Credential ids the authenticator no longer holds (a lost/stolen device). */
  lostCredentialIds?: string[];
}

async function keypairFromSeed(seed: string): Promise<Keypair> {
  const digest = await sha256(`PACTUM-PASSKEY-FIXTURE:${seed}`);
  return Keypair.fromRawEd25519Seed(Buffer.from(digest));
}

/**
 * Deterministic passkey fixture.
 *
 * Keypairs live in memory for the lifetime of the provider instance — exactly like
 * a hardware authenticator, and deliberately unlike a keystore: nothing secret is
 * ever persisted. `exportKeypair` / `importKeypair` exist so tests can simulate a
 * *different* device (or a stolen credential) holding a key it should not.
 */
export class DeterministicPasskeyProvider implements PasskeyProvider {
  readonly kind = 'deterministic-fixture';

  private readonly keypairs = new Map<string, Keypair>();
  private readonly labelSeeds: Record<string, string>;
  private unavailable: boolean;
  private readonly lost: Set<string>;

  constructor(options: DeterministicPasskeyProviderOptions = {}) {
    this.labelSeeds = { ...(options.labelSeeds ?? {}) };
    this.unavailable = options.unavailable ?? false;
    this.lost = new Set(options.lostCredentialIds ?? []);
  }

  /** Flip the provider "off the network" to exercise outage paths. */
  setUnavailable(unavailable: boolean): void {
    this.unavailable = unavailable;
  }

  /** Simulate the physical loss of a device still registered with the account. */
  markLost(credentialId: string): void {
    this.lost.add(credentialId);
    this.keypairs.delete(credentialId);
  }

  async enroll(request: PasskeyEnrollmentRequest): Promise<PasskeyEnrollmentResult> {
    this.assertAvailable('enroll');
    const seed = request.seed ?? this.labelSeeds[request.label];
    const keypair = seed ? await keypairFromSeed(seed) : Keypair.random();
    const publicKey = keypair.publicKey();
    const credentialId = await sha256Base64(
      utf8(`${request.account}:${publicKey}:${request.label}`),
    );
    this.keypairs.set(credentialId, keypair);
    this.lost.delete(credentialId);
    return { credentialId, publicKey, label: request.label, role: request.role };
  }

  async assert(request: PasskeyAssertRequest): Promise<SignedChallenge> {
    this.assertAvailable('assert');
    if (this.lost.has(request.credentialId)) {
      throw new AuthorityError(
        'PROVIDER_UNAVAILABLE',
        'This authenticator no longer holds the credential (device lost).',
        { credentialId: request.credentialId },
      );
    }
    const keypair = this.keypairs.get(request.credentialId);
    if (!keypair) {
      throw new AuthorityError(
        'PROVIDER_UNAVAILABLE',
        'No key material for this credential on this authenticator.',
        { credentialId: request.credentialId },
      );
    }
    const signature = keypair.sign(Buffer.from(request.challenge));
    return {
      credentialId: request.credentialId,
      challenge: toBase64(request.challenge),
      signature: toBase64(new Uint8Array(signature)),
    };
  }

  /** Fixture-only: inspect the key behind a credential (tests/tooling). */
  getKeypair(credentialId: string): Keypair | undefined {
    return this.keypairs.get(credentialId);
  }

  private assertAvailable(verb: string): void {
    if (this.unavailable) {
      throw new AuthorityError(
        'PROVIDER_UNAVAILABLE',
        `Passkey provider is unavailable; cannot ${verb}.`,
      );
    }
  }
}
