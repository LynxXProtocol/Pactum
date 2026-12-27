import { buildExplorerLink, isValidContractAddress, validateTransactionHash, type ExplorerLinkResult } from './explorerLinks';

export type PublicReceipt = {
  version: 'pact-public-receipt.v1';
  network: 'testnet' | 'mainnet' | 'futurenet';
  contractId: string;
  outcome: 'paid' | 'late';
  transactionHash: string;
};

export const isReceiptToken = (value: string): boolean => /^[A-Za-z0-9_-]{43}$/.test(value);

export function parsePublicReceipt(value: unknown): PublicReceipt | null {
  if (!value || typeof value !== 'object') return null;
  const r = value as Record<string, unknown>;
  const transactionHash = validateTransactionHash(r.transactionHash);
  if (r.version !== 'pact-public-receipt.v1' ||
      (r.network !== 'testnet' && r.network !== 'mainnet' && r.network !== 'futurenet') ||
      !isValidContractAddress(r.contractId) ||
      (r.outcome !== 'paid' && r.outcome !== 'late') ||
      !transactionHash) return null;
  return { version: r.version, network: r.network, contractId: r.contractId,
    outcome: r.outcome, transactionHash };
}

export function receiptExplorerLink(receipt: PublicReceipt, kind: 'tx' | 'contract'): ExplorerLinkResult {
  return buildExplorerLink({
    network: receipt.network,
    target: kind,
    id: kind === 'tx' ? receipt.transactionHash : receipt.contractId,
  });
}
