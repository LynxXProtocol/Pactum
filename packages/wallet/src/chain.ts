/**
 * `AuthorityChainAdapter` — the on-chain authority registry seam.
 *
 * Anchoring an authority change on Soroban is what makes a recovery durable and
 * independently auditable. The registry contract that will store authority state
 * is owned by PACT-056; PACT-057 defines the adapter and ships a deterministic
 * fixture so that anchoring success, outage, timeout, and retry paths are all
 * covered mechanically.
 *
 * Contract requirements the adapter encodes (documented for the PACT-056 owner):
 *   1. `submitAuthorityChange` MUST be idempotent on `event.operationId`.
 *   2. A retired/revoked credential MUST NOT be accepted as the authorizer of any
 *      subsequent change — the registry re-derives authority from its own state,
 *      never from the request body alone.
 *   3. The registry's `authorityVersion` MUST equal the version the event was
 *      minted against, or the anchor is rejected (optimistic concurrency).
 */
import { sha256Hex } from './crypto';
import { AuthorityError } from './errors';
import type { AccountAuthority, AuthorityChangeEvent } from './types';

export interface ChainAnchorResult {
  txHash: string;
  ledger: number;
}

export interface AuthorityChainAdapter {
  readonly kind: string;
  /** Anchor an authority change. MUST be idempotent on `operationId`. */
  submitAuthorityChange(event: AuthorityChangeEvent): Promise<ChainAnchorResult>;
}

export interface FixtureAuthorityChainOptions {
  /** Fail (outage) for these operation ids, deterministically. */
  failFor?: string[];
  /** Fail with a timeout instead of an outage error. */
  timeoutFor?: string[];
  /** Fail every call — models a total provider outage. */
  offline?: boolean;
  /** First ledger sequence used for anchors. */
  ledgerStart?: number;
}

/**
 * Deterministic in-memory anchoring fixture.
 *
 * `txHash` is derived from the event hash, so the same event always produces the
 * same anchor — which is exactly the idempotency property callers must observe.
 */
export class FixtureAuthorityChain implements AuthorityChainAdapter {
  readonly kind = 'fixture-chain';

  private readonly anchored = new Map<string, ChainAnchorResult>();
  private readonly failFor: Set<string>;
  private readonly timeoutFor: Set<string>;
  private offline: boolean;
  private readonly ledgerStart: number;
  private ledgerCounter = 0;

  constructor(options: FixtureAuthorityChainOptions = {}) {
    this.failFor = new Set(options.failFor ?? []);
    this.timeoutFor = new Set(options.timeoutFor ?? []);
    this.offline = options.offline ?? false;
    this.ledgerStart = options.ledgerStart ?? 1_000_000;
  }

  setOffline(offline: boolean): void {
    this.offline = offline;
  }

  /** Number of distinct anchors produced (diagnostics for tests/telemetry). */
  get anchoredCount(): number {
    return this.anchored.size;
  }

  async submitAuthorityChange(event: AuthorityChangeEvent): Promise<ChainAnchorResult> {
    // Idempotency first: a re-anchor of an already-anchored operation short-circuits
    // before any failure injection, so retries after a partial failure are safe.
    const existing = this.anchored.get(event.operationId);
    if (existing) return existing;

    if (this.offline || this.failFor.has(event.operationId)) {
      throw new AuthorityError('CHAIN_UNAVAILABLE', 'Authority registry is unavailable.', {
        operationId: event.operationId,
      });
    }
    if (this.timeoutFor.has(event.operationId)) {
      throw new AuthorityError('CHAIN_UNAVAILABLE', 'Authority registry anchor timed out.', {
        operationId: event.operationId,
        timeout: true,
      });
    }

    const txHash = await sha256Hex(`PACTUM-AUTHORITY-ANCHOR:${event.hash}`);
    const result: ChainAnchorResult = {
      txHash,
      ledger: this.ledgerStart + this.ledgerCounter,
    };
    this.ledgerCounter += 1;
    this.anchored.set(event.operationId, result);
    return result;
  }
}

/** Read-side seam: fetch the registry's view of an account's authority. */
export interface AuthorityRegistryReader {
  readonly kind: string;
  fetchAuthority(account: string): Promise<AccountAuthority | null>;
}
