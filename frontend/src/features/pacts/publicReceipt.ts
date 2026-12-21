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
  if (r.version !== 'pact-public-receipt.v1' ||
      (r.network !== 'testnet' && r.network !== 'mainnet' && r.network !== 'futurenet') ||
      typeof r.contractId !== 'string' || !/^C[A-Z2-7]{55}$/.test(r.contractId) ||
      (r.outcome !== 'paid' && r.outcome !== 'late') ||
      typeof r.transactionHash !== 'string' || !/^[a-f0-9]{64}$/.test(r.transactionHash)) return null;
  return { version: r.version, network: r.network, contractId: r.contractId,
    outcome: r.outcome, transactionHash: r.transactionHash };
}

export function receiptExplorerUrl(receipt: PublicReceipt, kind: 'tx' | 'contract'): string {
  const id = kind === 'tx' ? receipt.transactionHash : receipt.contractId;
  return `https://stellar.expert/explorer/${receipt.network}/${kind}/${id}`;
}
