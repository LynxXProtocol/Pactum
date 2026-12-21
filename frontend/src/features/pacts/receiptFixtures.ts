import type { ReceiptTransport } from './receiptApi';
import {
  ReceiptApiError,
  type PaymentReceipt,
  type ReceiptOutcome,
} from './receiptTypes';
import { FIXTURE_BUYER, FIXTURE_PACT_ID, FIXTURE_SELLER } from './fixtures';

export { FIXTURE_BUYER, FIXTURE_PACT_ID, FIXTURE_SELLER };

/** Deterministic PACT-082 receipt fixtures for tests and local walkthroughs. */

export const FIXTURE_RECEIPT_ID = 'rcptv1_fixture_0001';
export const FIXTURE_TX_HASH = `${'ab'.repeat(32)}`;
export const FIXTURE_LEDGER = 1_234_567;

const GROSS = '1250000000'; // 125.0000000 XLM
const FEE = '3750000'; // 0.3750000 XLM (30 bps)
const NET = '1246250000';
const SPLIT_NET = '800000000';
const SPLIT_REFUND = '400000000';
const SPLIT_FEE = '50000000';

const BASE = {
  apiVersion: 'v1' as const,
  receiptVersion: 'receipt-082.v1' as const,
  receiptId: FIXTURE_RECEIPT_ID,
  pactId: FIXTURE_PACT_ID,
  network: 'testnet' as const,
  issuedAt: '2026-12-04T09:00:00.000Z',
  asset: { code: 'XLM', issuer: null },
  decimals: 7,
  buyer: FIXTURE_BUYER,
  seller: FIXTURE_SELLER,
};

const EXPLORER = { transactionHash: FIXTURE_TX_HASH, ledger: FIXTURE_LEDGER };

const CONFIRMATION = {
  receiptId: 'rcpt_fixture_0001',
  revisionId: 'rev_fixture_0002',
  confirmedAt: '2026-12-03T12:00:00.000Z',
  confirmedBy: FIXTURE_SELLER,
};

export function createFixtureReceipt(
  overrides: Partial<PaymentReceipt> = {},
): PaymentReceipt {
  return {
    ...BASE,
    outcome: 'paid',
    amounts: { gross: GROSS, fee: FEE, net: NET },
    explorerRef: EXPLORER,
    deliveryConfirmation: CONFIRMATION,
    stale: false,
    ...overrides,
  };
}

export function createFixtureReceiptForOutcome(outcome: ReceiptOutcome): PaymentReceipt {
  switch (outcome) {
    case 'awaiting_funding':
    case 'funded':
      return createFixtureReceipt({
        outcome,
        amounts: { gross: GROSS, fee: '0', net: '0' },
        explorerRef: null,
        deliveryConfirmation: null,
      });
    case 'delivery_submitted':
      return createFixtureReceipt({
        outcome,
        amounts: { gross: GROSS, fee: '0', net: '0' },
        explorerRef: null,
        deliveryConfirmation: CONFIRMATION,
      });
    case 'disputed':
      return createFixtureReceipt({
        outcome,
        amounts: { gross: GROSS, fee: '0', net: '0' },
        explorerRef: null,
        deliveryConfirmation: CONFIRMATION,
      });
    case 'paid':
    case 'late_paid':
      return createFixtureReceipt({ outcome });
    case 'split_resolved':
      return createFixtureReceipt({
        outcome,
        amounts: { gross: GROSS, fee: SPLIT_FEE, net: SPLIT_NET, refund: SPLIT_REFUND },
      });
    case 'refunded':
    case 'cancelled':
      return createFixtureReceipt({
        outcome,
        amounts: { gross: GROSS, fee: '0', net: '0', refund: GROSS },
        explorerRef: outcome === 'refunded' ? EXPLORER : null,
      });
  }
}

export interface FixtureReceiptTransport extends ReceiptTransport {
  getReceipt(): PaymentReceipt | null;
  setReceipt(next: PaymentReceipt | null): void;
}

export function createFixtureReceiptTransport(
  seed: PaymentReceipt | null = createFixtureReceipt(),
  options: { failNextLoad?: boolean; staleNextLoad?: boolean } = {},
): FixtureReceiptTransport {
  let receipt = seed ? structuredClone(seed) : null;
  const flags = { ...options };

  return {
    getReceipt: () => (receipt ? structuredClone(receipt) : null),
    setReceipt: (next) => {
      receipt = next ? structuredClone(next) : null;
    },
    async fetchReceipt(pactId) {
      if (flags.failNextLoad) {
        flags.failNextLoad = false;
        throw new ReceiptApiError('NETWORK', 'Receipt service unavailable. Retry.', {
          retryable: true,
        });
      }
      if (flags.staleNextLoad) {
        flags.staleNextLoad = false;
        if (receipt && receipt.pactId === pactId) {
          return structuredClone({ ...receipt, stale: true });
        }
      }
      if (!receipt || receipt.pactId !== pactId) return null;
      return structuredClone(receipt);
    },
  };
}
