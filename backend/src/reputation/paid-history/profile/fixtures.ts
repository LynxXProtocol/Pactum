/**
 * Deterministic synthetic Stellar testnet fixtures and signature verifier
 * for Profile Ownership & Account Linking tests (Issue #509).
 */
import crypto from 'node:crypto';
import type { PaidPactRecord } from '../types';
import { normalizeWallet } from './profileStore';
import type { Clock, SignedActionProof, WalletSignatureVerifier } from './types';

export const WALLET_ALICE_PRIMARY = 'GALICEPRIMARYAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
export const WALLET_ALICE_SECONDARY = 'GALICESECONDARYAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
export const WALLET_BOB_PRIMARY = 'GBOBPRIMARYAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
export const WALLET_ATTACKER = 'GATTACKERAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
export const WALLET_COUNTERPARTY_1 = 'GCOUNTERPARTY1AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
export const WALLET_COUNTERPARTY_2 = 'GCOUNTERPARTY2AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

export class TestClock implements Clock {
  private current: number;
  constructor(initialSeconds = 1_760_000_000) {
    this.current = initialSeconds;
  }
  nowSeconds(): number {
    return this.current;
  }
  advance(seconds: number): void {
    this.current += seconds;
  }
}

/**
 * Deterministic HMAC-SHA256 fixture verifier simulating Ed25519 wallet signatures
 * without embedding any real private keys.
 */
export function createFixtureVerifier(): {
  verifier: WalletSignatureVerifier;
  sign: (
    wallet: string,
    payload: string,
    nonce: string,
    issuedAt: number,
    expiresAt: number,
  ) => SignedActionProof;
} {
  const signRaw = (wallet: string, payload: string): string => {
    const normalized = normalizeWallet(wallet);
    return crypto.createHmac('sha256', `fixture-key:${normalized}`).update(payload).digest('hex');
  };

  return {
    verifier: {
      verify({ wallet, payload, signature }): boolean {
        const expected = signRaw(wallet, payload);
        return signature === expected;
      },
    },
    sign(wallet, payload, nonce, issuedAt, expiresAt): SignedActionProof {
      return {
        wallet: normalizeWallet(wallet),
        nonce,
        issuedAt,
        expiresAt,
        signature: signRaw(wallet, payload),
      };
    },
  };
}

export function makePaidRecord(
  overrides: Partial<PaidPactRecord> & { pactId: string; subject: string; counterparty: string },
): PaidPactRecord {
  return {
    category: 'paid',
    dueAt: '2026-06-10T00:00:00Z',
    finalizedAt: '2026-06-09T12:00:00Z',
    paidAmountMinor: 100_00,
    refundAmountMinor: 0,
    evidence: { kind: 'settlement_receipt', verified: true, reference: `tx_${overrides.pactId}` },
    ...overrides,
  };
}
