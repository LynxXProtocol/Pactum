import {
  ReceiptApiError,
  type PaymentReceipt,
  type ReceiptAmounts,
  type ReceiptAsset,
  type ReceiptDeliveryConfirmation,
  type ReceiptExplorerReference,
  type ReceiptNetwork,
  type ReceiptOutcome,
} from './receiptTypes';

/**
 * Private receipt guard (PACT-102).
 *
 * A receipt describes payment state only. Any response that carries private
 * evidence, private terms, public/shared URLs, signatures, seeds or signed XDR
 * is rejected before it can reach UI state or an export file.
 */

const RECEIPT_ID = /^[A-Za-z0-9_-]{8,128}$/;
const PACT_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const AMOUNT = /^(0|[1-9][0-9]*)$/;
const TX_HASH = /^[a-f0-9]{64}$/;
const STELLAR_ADDRESS = /^G[A-Z2-7]{55}$/;
const ASSET_CODE = /^[A-Za-z0-9]{1,12}$/;
const SECRET_SEED = /(^|[^A-Za-z0-9])S[A-Z2-7]{55}([^A-Za-z0-9]|$)/;
const URL_VALUE = /^(?:https?:|blob:|data:|file:)/i;

const NETWORKS: readonly ReceiptNetwork[] = ['testnet', 'futurenet', 'mainnet', 'custom'];
const OUTCOMES: readonly ReceiptOutcome[] = [
  'awaiting_funding',
  'funded',
  'delivery_submitted',
  'paid',
  'late_paid',
  'split_resolved',
  'refunded',
  'cancelled',
  'disputed',
];

const FORBIDDEN_KEYS = new Set([
  'evidence',
  'evidenceid',
  'evidenceurl',
  'evidencebytes',
  'evidencefile',
  'evidencepath',
  'filename',
  'file',
  'files',
  'content',
  'contents',
  'terms',
  'privateterms',
  'termsplaintext',
  'privateevidence',
  'url',
  'publicurl',
  'downloadurl',
  'shareurl',
  'href',
  'path',
  'secret',
  'secretkey',
  'seed',
  'mnemonic',
  'privatekey',
  'signingkey',
  'signature',
  'signedxdr',
  'xdr',
  'envelope',
  'envelopexdr',
]);

function invalid(message: string): never {
  throw new ReceiptApiError('VALIDATION', message);
}

const FORBIDDEN_KEY_PARTS = [
  'evidence',
  'privateterm',
  'termsplaintext',
  'termstext',
  'signature',
  'secret',
  'seed',
  'mnemonic',
  'privatekey',
  'signingkey',
  'signedxdr',
  'envelope',
  'filename',
];

function normalizeKey(key: string): string {
  return key.replace(/[^a-z0-9]/gi, '').toLowerCase();
}

function isForbiddenKey(key: string): boolean {
  const normalized = normalizeKey(key);
  return (
    FORBIDDEN_KEYS.has(normalized) ||
    FORBIDDEN_KEY_PARTS.some((part) => normalized.includes(part))
  );
}

function assertNoPrivateData(value: unknown, path = 'receipt'): void {
  if (typeof value === 'string') {
    if (URL_VALUE.test(value)) {
      invalid(`${path} must not contain a URL or link.`);
    }
    if (SECRET_SEED.test(value)) {
      invalid(`${path} must not contain secret key material.`);
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoPrivateData(item, `${path}[${index}]`));
    return;
  }
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (isForbiddenKey(key)) {
      invalid('Receipts must not include private evidence, terms or signing material.');
    }
    assertNoPrivateData(child, `${path}.${key}`);
  }
}

function parseAmount(value: unknown, field: string): bigint {
  if (typeof value !== 'string' || !AMOUNT.test(value)) {
    invalid(`Receipt amount ${field} is invalid.`);
  }
  try {
    return BigInt(value);
  } catch {
    invalid(`Receipt amount ${field} is invalid.`);
  }
}

function validateAsset(raw: unknown): ReceiptAsset {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    invalid('Receipt asset is invalid.');
  }
  const record = raw as Record<string, unknown>;
  if (typeof record.code !== 'string' || !ASSET_CODE.test(record.code)) {
    invalid('Receipt asset code is invalid.');
  }
  if (
    record.issuer !== null &&
    record.issuer !== undefined &&
    (typeof record.issuer !== 'string' || !STELLAR_ADDRESS.test(record.issuer))
  ) {
    invalid('Receipt asset issuer is invalid.');
  }
  return {
    code: record.code,
    issuer: typeof record.issuer === 'string' ? record.issuer : null,
  };
}

function validateAmounts(raw: unknown, outcome: ReceiptOutcome): ReceiptAmounts {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    invalid('Receipt amounts are invalid.');
  }
  const record = raw as Record<string, unknown>;
  const gross = parseAmount(record.gross, 'gross');
  const fee = parseAmount(record.fee, 'fee');
  const net = parseAmount(record.net, 'net');
  const refund = record.refund === undefined ? null : parseAmount(record.refund, 'refund');

  if (fee > gross) invalid('Receipt fee cannot exceed the gross amount.');
  if (net > gross) invalid('Receipt net amount cannot exceed the gross amount.');
  if (refund !== null && refund > gross) {
    invalid('Receipt refund cannot exceed the gross amount.');
  }

  switch (outcome) {
    case 'paid':
    case 'late_paid':
      if (refund !== null && refund !== 0n) invalid('A paid receipt cannot include a buyer refund.');
      if (net + fee !== gross) invalid('Paid receipt amounts must conserve the gross amount.');
      break;
    case 'split_resolved':
      if (refund === null) invalid('A split receipt requires a buyer refund amount.');
      if (net + refund + fee !== gross) {
        invalid('Split receipt amounts must conserve the gross amount.');
      }
      break;
    case 'refunded':
      if (fee !== 0n || net !== 0n || refund !== gross) {
        invalid('A refunded receipt must refund the full gross amount with zero fee.');
      }
      break;
    case 'cancelled':
      if (fee !== 0n || net !== 0n || refund !== gross) {
        invalid('A cancelled receipt must refund the full gross amount with zero fee.');
      }
      break;
    case 'awaiting_funding':
    case 'funded':
    case 'delivery_submitted':
    case 'disputed':
      if (net !== 0n) invalid('An unsettled receipt cannot report a seller payout.');
      if (refund !== null && refund !== 0n) {
        invalid('An unsettled receipt cannot report a buyer refund.');
      }
      break;
  }

  return {
    gross: gross.toString(),
    fee: fee.toString(),
    net: net.toString(),
    ...(refund !== null ? { refund: refund.toString() } : {}),
  };
}

function validateExplorerRef(raw: unknown): ReceiptExplorerReference | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) invalid('Explorer reference is invalid.');
  const record = raw as Record<string, unknown>;
  if (typeof record.transactionHash !== 'string' || !TX_HASH.test(record.transactionHash)) {
    invalid('Explorer transaction hash is invalid.');
  }
  if (
    record.ledger !== undefined &&
    record.ledger !== null &&
    (typeof record.ledger !== 'number' ||
      !Number.isSafeInteger(record.ledger) ||
      record.ledger <= 0)
  ) {
    invalid('Explorer ledger is invalid.');
  }
  return {
    transactionHash: record.transactionHash,
    ...(typeof record.ledger === 'number' ? { ledger: record.ledger } : {}),
  };
}

function validateDeliveryConfirmation(raw: unknown): ReceiptDeliveryConfirmation | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    invalid('Delivery confirmation is invalid.');
  }
  const record = raw as Record<string, unknown>;
  if (typeof record.receiptId !== 'string' || !RECEIPT_ID.test(record.receiptId)) {
    invalid('Delivery confirmation receipt id is invalid.');
  }
  if (typeof record.revisionId !== 'string' || record.revisionId.length === 0) {
    invalid('Delivery confirmation revision id is invalid.');
  }
  if (
    typeof record.confirmedAt !== 'string' ||
    Number.isNaN(new Date(record.confirmedAt).getTime())
  ) {
    invalid('Delivery confirmation timestamp is invalid.');
  }
  if (typeof record.confirmedBy !== 'string' || !STELLAR_ADDRESS.test(record.confirmedBy)) {
    invalid('Delivery confirmation signer is invalid.');
  }
  return {
    receiptId: record.receiptId,
    revisionId: record.revisionId,
    confirmedAt: record.confirmedAt,
    confirmedBy: record.confirmedBy,
  };
}

/** Validates and copies only receipt-safe fields from an untrusted snapshot. */
export function assertPrivateReceipt(snapshot: unknown): PaymentReceipt {
  assertNoPrivateData(snapshot);
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
    invalid('Malformed payment receipt response.');
  }
  const record = snapshot as Record<string, unknown>;

  if (record.apiVersion !== 'v1') invalid('Unsupported receipt API version.');
  if (record.receiptVersion !== 'receipt-082.v1') {
    invalid('Unsupported receipt schema version.');
  }
  if (typeof record.receiptId !== 'string' || !RECEIPT_ID.test(record.receiptId)) {
    invalid('Receipt id must be an opaque identifier.');
  }
  if (typeof record.pactId !== 'string' || !PACT_ID.test(record.pactId)) {
    invalid('Receipt pact id is invalid.');
  }
  if (!NETWORKS.includes(record.network as ReceiptNetwork)) {
    invalid('Receipt network is invalid.');
  }
  if (
    typeof record.issuedAt !== 'string' ||
    Number.isNaN(new Date(record.issuedAt).getTime())
  ) {
    invalid('Receipt issue time is invalid.');
  }
  if (!OUTCOMES.includes(record.outcome as ReceiptOutcome)) {
    invalid('Receipt outcome is invalid.');
  }
  if (
    typeof record.decimals !== 'number' ||
    !Number.isSafeInteger(record.decimals) ||
    record.decimals < 0 ||
    record.decimals > 18
  ) {
    invalid('Receipt decimals are invalid.');
  }
  if (typeof record.buyer !== 'string' || !STELLAR_ADDRESS.test(record.buyer)) {
    invalid('Receipt buyer address is invalid.');
  }
  if (typeof record.seller !== 'string' || !STELLAR_ADDRESS.test(record.seller)) {
    invalid('Receipt seller address is invalid.');
  }

  const outcome = record.outcome as ReceiptOutcome;
  const asset = validateAsset(record.asset);
  const amounts = validateAmounts(record.amounts, outcome);
  const explorerRef = validateExplorerRef(record.explorerRef);
  const deliveryConfirmation = validateDeliveryConfirmation(record.deliveryConfirmation);

  return {
    apiVersion: 'v1',
    receiptVersion: 'receipt-082.v1',
    receiptId: record.receiptId,
    pactId: record.pactId,
    network: record.network as ReceiptNetwork,
    issuedAt: record.issuedAt,
    outcome,
    asset,
    decimals: record.decimals,
    amounts,
    buyer: record.buyer,
    seller: record.seller,
    explorerRef,
    deliveryConfirmation,
    ...(record.stale === true ? { stale: true } : {}),
  };
}
