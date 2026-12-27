import { formatTokenAmount } from './canonicalIntent';
import type { PaymentReceipt, ReceiptNetwork, ReceiptOutcome } from './receiptTypes';

export interface ReceiptStatusMeta {
  readonly label: string;
  readonly completed: boolean;
  readonly tone: 'success' | 'progress' | 'neutral' | 'attention';
  readonly description: string;
}

const COMPLETED_OUTCOMES: ReadonlySet<ReceiptOutcome> = new Set([
  'paid',
  'late_paid',
  'split_resolved',
]);

/**
 * A receipt is "completed" only when the outcome is a settled payout AND a
 * public confirmed transaction reference exists. A submitted delivery, a
 * refund, a cancellation or a dispute is never labelled completed.
 */
export function isReceiptCompleted(receipt: PaymentReceipt): boolean {
  return COMPLETED_OUTCOMES.has(receipt.outcome) && receipt.explorerRef !== null;
}

export function getReceiptStatusMeta(receipt: PaymentReceipt): ReceiptStatusMeta {
  const completed = isReceiptCompleted(receipt);
  switch (receipt.outcome) {
    case 'awaiting_funding':
      return {
        label: 'Awaiting funding',
        completed: false,
        tone: 'neutral',
        description: 'The pact has not been funded yet. No payment has been settled.',
      };
    case 'funded':
      return {
        label: 'Funded — not delivered',
        completed: false,
        tone: 'progress',
        description: 'Funds are held in escrow. Payment is not released until delivery is approved.',
      };
    case 'delivery_submitted':
      return {
        label: 'Delivery submitted — not completed',
        completed: false,
        tone: 'progress',
        description: 'The seller submitted delivery. Buyer approval is still required.',
      };
    case 'paid':
      return completed
        ? {
            label: 'Completed — paid',
            completed: true,
            tone: 'success',
            description: 'Escrow was released to the seller and confirmed on-chain.',
          }
        : {
            label: 'Paid — awaiting transaction confirmation',
            completed: false,
            tone: 'progress',
            description: 'Escrow release was reported, but no confirmed transaction reference is available.',
          };
    case 'late_paid':
      return completed
        ? {
            label: 'Completed — paid late',
            completed: true,
            tone: 'success',
            description: 'Escrow was released to the seller after the due time and confirmed on-chain.',
          }
        : {
            label: 'Paid late — awaiting transaction confirmation',
            completed: false,
            tone: 'progress',
            description: 'A late release was reported, but no confirmed transaction reference is available.',
          };
    case 'split_resolved':
      return completed
        ? {
            label: 'Completed — split resolution',
            completed: true,
            tone: 'success',
            description: 'The resolver allocation was settled on-chain between buyer and seller.',
          }
        : {
            label: 'Split resolved — awaiting transaction confirmation',
            completed: false,
            tone: 'progress',
            description: 'A split allocation was reported, but no confirmed transaction reference is available.',
          };
    case 'refunded':
      return {
        label: 'Refunded — not completed',
        completed: false,
        tone: 'neutral',
        description: 'Escrow was returned to the buyer. This is not a completed payment.',
      };
    case 'cancelled':
      return {
        label: 'Cancelled — not completed',
        completed: false,
        tone: 'neutral',
        description: 'The pact was cancelled and escrow was returned. This is not a completed payment.',
      };
    case 'disputed':
      return {
        label: 'Disputed — funds frozen, not completed',
        completed: false,
        tone: 'attention',
        description: 'Escrow is frozen until the designated resolver allocates the outcome.',
      };
  }
}

const EXPLORER_BASE: Record<ReceiptNetwork, string | null> = {
  testnet: 'https://stellar.expert/explorer/testnet/tx/',
  futurenet: 'https://stellar.expert/explorer/futurenet/tx/',
  mainnet: 'https://stellar.expert/explorer/public/tx/',
  custom: null,
};

const TX_HASH = /^[a-f0-9]{64}$/;

/** Builds a public explorer URL only for a well-formed transaction hash. */
export function explorerUrl(network: ReceiptNetwork, transactionHash: string): string | null {
  const base = EXPLORER_BASE[network];
  if (!base || !TX_HASH.test(transactionHash)) return null;
  return `${base}${transactionHash}`;
}

export function shortHash(value: string): string {
  if (value.length <= 16) return value;
  return `${value.slice(0, 8)}…${value.slice(-8)}`;
}

export function truncateAddress(address: string): string {
  return address.length > 12 ? `${address.slice(0, 6)}…${address.slice(-4)}` : address;
}

export function formatReceiptAmount(amount: string, decimals: number): string {
  try {
    return formatTokenAmount(BigInt(amount), decimals);
  } catch {
    return '—';
  }
}

export function formatReceiptDateTime(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString();
}
