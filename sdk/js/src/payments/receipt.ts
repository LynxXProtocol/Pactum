import type { PublicCompletionReceiptV1 } from '../paidHistory.js';

export type PaidHistoryType = 'paid-history';
export type PublicReceiptKind = 'tx' | 'contract';

export interface PublicReceiptExplorerLinks {
  transaction: string;
  contract: string;
}

const EXPLORER_BASE: Record<PublicCompletionReceiptV1['network'], string> = {
  testnet: 'https://stellar.expert/explorer/testnet',
  futurenet: 'https://stellar.expert/explorer/futurenet',
  mainnet: 'https://stellar.expert/explorer/public',
};

export function getPublicReceiptExplorerUrl(
  receipt: Pick<PublicCompletionReceiptV1, 'network' | 'transactionHash' | 'contractId'>,
  kind: PublicReceiptKind,
): string {
  const id = kind === 'tx' ? receipt.transactionHash : receipt.contractId;
  return `${EXPLORER_BASE[receipt.network]}/${kind}/${id}`;
}

export function getPublicReceiptExplorerLinks(
  receipt: Pick<PublicCompletionReceiptV1, 'network' | 'transactionHash' | 'contractId'>,
): PublicReceiptExplorerLinks {
  return {
    transaction: getPublicReceiptExplorerUrl(receipt, 'tx'),
    contract: getPublicReceiptExplorerUrl(receipt, 'contract'),
  };
}

export function describePaidHistoryType(): PaidHistoryType {
  return 'paid-history';
}

export function describeReceiptHistoryType(receipt: Pick<PublicCompletionReceiptV1, 'version' | 'outcome'>): string {
  return `${receipt.version}:${receipt.outcome}`;
}
