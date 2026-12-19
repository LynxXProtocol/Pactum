/**
 * Bounded transaction explanation model (PACT-058).
 *
 * Decodes a Stellar / Soroban TransactionEnvelope XDR into a bounded, human-readable,
 * canonically hash-bound explanation so users see exactly what a pact action asks them
 * to authorize BEFORE any wallet signs or submits.
 *
 * Security & protocol invariants:
 * - Rejects oversized base64 envelopes, excessive operation counts, and malformed XDR
 *   before performing deep decoding (bounded CPU/memory).
 * - Decodes expected Soroban contract calls, fee-bump envelopes, asset/amount/recipient
 *   transfers, and signer roles (tx source, fee payer, op source, Soroban authorizers).
 * - Preserves unsupported-operation uncertainty (`supported: false`, `uncertaintyReason`,
 *   `hasUnsupportedOperations: true`, `canAutoApprove: false`) — never guesses or hides
 *   what an unrecognized operation does.
 * - Fails closed on unsupported networks and canonical intent divergence
 *   (`assertExplanationMatchesIntent`), ensuring displayed intent can never differ from
 *   the canonical transaction being signed.
 * - Never exposes raw secret keys, full raw XDR blobs, or oversized private agreement
 *   strings in explanations or errors.
 */

import {
  Address,
  Asset,
  FeeBumpTransaction,
  Networks,
  StrKey,
  Transaction,
  TransactionBuilder,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';
import { PACTUM_NETWORK_PASSPHRASE } from '../wallet';

/** Maximum accepted base64 XDR length (64 KiB). */
export const MAX_XDR_BASE64_LENGTH = 65_536;

/** Maximum number of operations decoded per transaction envelope. */
export const MAX_OPERATIONS_PER_TX = 20;

/** Maximum recursion depth when summarizing Soroban ScVal arguments. */
export const MAX_SCVAL_DEPTH = 8;

/** Maximum collection entries inspected per ScVal vec/map. */
export const MAX_SCVAL_ITEMS = 64;

/** Maximum displayed string length before redacting/truncating private payloads. */
export const MAX_DISPLAY_STRING_LENGTH = 80;

export type TransactionExplanationErrorCode =
  | 'OVERSIZED_INPUT'
  | 'INVALID_XDR'
  | 'UNSUPPORTED_NETWORK'
  | 'TOO_MANY_OPERATIONS'
  | 'INTENT_MISMATCH'
  | 'UNSUPPORTED_OPERATION';

export class TransactionExplanationError extends Error {
  readonly code: TransactionExplanationErrorCode;

  constructor(code: TransactionExplanationErrorCode, message: string) {
    super(message);
    this.name = 'TransactionExplanationError';
    this.code = code;
  }
}

export type SignerRole =
  | 'tx_source'
  | 'fee_payer'
  | 'op_source'
  | 'soroban_authorizer';

export interface SignerRoleEntry {
  readonly address: string;
  readonly role: SignerRole;
  readonly isConnectedUser: boolean;
  readonly operationIndex?: number;
}

export interface KnownAssetInfo {
  readonly code: string;
  readonly decimals: number;
}

export interface ExplainedAssetAmount {
  readonly assetCode: string;
  readonly assetId: string;
  readonly amountRaw: string;
  readonly amountFormatted?: string;
  readonly decimals?: number;
  readonly assetSupported: boolean;
}

export interface ExplainedFeeBump {
  readonly feeSource: string;
  readonly maxFeeStroops: string;
  readonly innerTxHash: string;
  readonly outerSignatureCount: number;
}

/**
 * A SEP-41 `transfer(from, to, amount)` the signer authorizes inside a
 * Soroban auth entry's invocation tree (e.g. the registry dispute stake,
 * which the registry pulls from the caller through its configured
 * DisputeToken contract). Decoded from the exact prepared transaction, so
 * token contract and amount are authoritative — never assumed.
 */
export interface ExplainedAuthorizedTransfer {
  /** Token contract the transfer is authorized on. */
  readonly contractId: string;
  readonly from: string;
  readonly to: string;
  readonly transfer: ExplainedAssetAmount;
}

export interface ExplainedSorobanCall {
  readonly kind: 'contract_call';
  readonly index: number;
  readonly supported: true;
  readonly contractId: string;
  readonly expectedContract: boolean;
  readonly functionName: string;
  readonly knownAction: boolean;
  readonly actionLabel: string;
  readonly summary: string;
  readonly argsSummary: readonly string[];
  readonly recipient?: string;
  readonly sender?: string;
  readonly transfer?: ExplainedAssetAmount;
  /** Token transfers authorized in this call's auth-entry invocation trees. */
  readonly authorizedTransfers?: readonly ExplainedAuthorizedTransfer[];
  readonly authorizers: readonly string[];
  readonly sourceAccount?: string;
}

export interface ExplainedPaymentOperation {
  readonly kind: 'payment';
  readonly index: number;
  readonly supported: true;
  readonly operationType:
    | 'payment'
    | 'createAccount'
    | 'pathPaymentStrictSend'
    | 'pathPaymentStrictReceive';
  readonly recipient: string;
  readonly transfer: ExplainedAssetAmount;
  readonly summary: string;
  readonly sourceAccount?: string;
}

export interface ExplainedUnsupportedOperation {
  readonly kind: 'unsupported';
  readonly index: number;
  readonly supported: false;
  readonly operationType: string;
  readonly uncertaintyReason: string;
  readonly summary: string;
  readonly sourceAccount?: string;
}

export type ExplainedOperation =
  | ExplainedSorobanCall
  | ExplainedPaymentOperation
  | ExplainedUnsupportedOperation;

export interface TransactionExplanation {
  readonly envelopeType: 'tx_v1' | 'tx_v0' | 'fee_bump';
  readonly txHash: string;
  readonly networkPassphrase: string;
  readonly sourceAccount: string;
  readonly sequence: string;
  readonly feeStroops: string;
  readonly timeBounds?: {
    readonly minTime: string;
    readonly maxTime: string;
  };
  readonly memoType: string;
  readonly signatureCount: number;
  readonly feeBump?: ExplainedFeeBump;
  readonly operations: readonly ExplainedOperation[];
  readonly signerRoles: readonly SignerRoleEntry[];
  readonly hasUnsupportedOperations: boolean;
  readonly hasUnsupportedAssets: boolean;
  readonly uncertaintyWarnings: readonly string[];
  /**
   * True only when every operation and asset is recognized and no uncertainty
   * warnings remain. Callers must still require explicit user confirmation.
   */
  readonly canAutoApprove: boolean;
  readonly summary: string;
}

export interface ExplainTransactionOptions {
  /** Expected Stellar network passphrase (defaults to canonical Pactum Testnet). */
  networkPassphrase?: string;
  /** Additional allowed passphrases beyond the canonical Pactum network. */
  allowedNetworkPassphrases?: readonly string[];
  /** Connected user's Stellar address (G...) to flag signer roles. */
  signerAddress?: string;
  /** Expected Pactum contract ID(s) for contract call verification. */
  expectedContractIds?: readonly string[];
  /** Known assets keyed by 'native', 'CODE:ISSUER', or SEP-41 contract ID. */
  knownAssets?: Readonly<Record<string, KnownAssetInfo>>;
  /** Override max XDR base64 length (clamped to MAX_XDR_BASE64_LENGTH). */
  maxXdrLength?: number;
  /** Override max operation count (clamped to MAX_OPERATIONS_PER_TX). */
  maxOperations?: number;
}

export interface ExpectedTransactionIntent {
  /** Expected canonical transaction hash (hex) to bind displayed intent to XDR. */
  txHash?: string;
  /** Expected network passphrase. */
  networkPassphrase?: string;
  /** Expected source account or authorized signer address. */
  signerAddress?: string;
  /** Expected sequence number (rejects stale transactions). */
  expectedSequence?: string;
  /** Expected Soroban contract ID. */
  contractId?: string;
  /** Expected Soroban contract function name. */
  functionName?: string;
  /** Expected recipient address (for transfer/payment operations). */
  recipient?: string;
  /** Expected asset identifier ('native', 'CODE:ISSUER', or contract ID). */
  assetId?: string;
  /** Expected exact atomic amount string. */
  amountRaw?: string;
  /** Whether to allow unsupported operations (defaults to false — fail closed). */
  allowUnsupportedOperations?: boolean;
  /** Whether to allow unsupported assets (defaults to false — fail closed). */
  allowUnsupportedAssets?: boolean;
}

const KNOWN_PACT_ACTIONS: Readonly<Record<string, string>> = Object.freeze({
  create_commitment: 'Create payment pact',
  create_pact: 'Create payment pact',
  fund: 'Fund pact escrow',
  fund_escrow: 'Fund pact escrow',
  attest: 'Attest pact outcome',
  dispute: 'Open pact dispute',
  resolve_dispute: 'Resolve pact dispute',
  release: 'Release pact funds',
  refund: 'Refund pact funds',
  cancel: 'Cancel pact',
  transfer: 'Transfer token',
  approve: 'Approve token allowance',
});

// Resolve after module initialization because wallet re-exports this module.
function defaultAllowedPassphrases(): readonly string[] {
  return Object.freeze([
    PACTUM_NETWORK_PASSPHRASE,
    Networks.TESTNET,
    Networks.STANDALONE,
    'Standalone Network ; February 2017',
  ]);
}

const DEFAULT_KNOWN_ASSETS: Readonly<Record<string, KnownAssetInfo>> = Object.freeze({
  native: Object.freeze({ code: 'XLM', decimals: 7 }),
  CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA: Object.freeze({
    code: 'USDC',
    decimals: 7,
  }),
});

function formatAtomicAmount(raw: string, decimals: number): string | undefined {
  if (!/^-?\d+$/.test(raw)) return undefined;
  const negative = raw.startsWith('-');
  const digits = negative ? raw.slice(1) : raw;
  if (decimals <= 0) return raw;
  const padded = digits.padStart(decimals + 1, '0');
  const intPart = padded.slice(0, padded.length - decimals);
  const fracPart = padded.slice(padded.length - decimals).replace(/0+$/, '');
  const formatted = fracPart.length > 0 ? `${intPart}.${fracPart}` : intPart;
  return negative ? `-${formatted}` : formatted;
}

function summarizeBoundedScVal(
  val: xdr.ScVal,
  depth = 0,
): { summary: string; truncated: boolean } {
  if (depth > MAX_SCVAL_DEPTH) {
    return { summary: '<nested-depth-limit>', truncated: true };
  }

  const kind = val.switch().name;
  try {
    switch (kind) {
      case 'scvBool':
        return { summary: String(val.b()), truncated: false };
      case 'scvVoid':
        return { summary: 'void', truncated: false };
      case 'scvU32':
        return { summary: String(val.u32()), truncated: false };
      case 'scvI32':
        return { summary: String(val.i32()), truncated: false };
      case 'scvU64':
        return { summary: val.u64().toString(), truncated: false };
      case 'scvI64':
        return { summary: val.i64().toString(), truncated: false };
      case 'scvU128':
      case 'scvI128':
      case 'scvU256':
      case 'scvI256':
        return { summary: String(scValToNative(val)), truncated: false };
      case 'scvSymbol': {
        const sym = val.sym().toString('utf8');
        return {
          summary:
            sym.length > MAX_DISPLAY_STRING_LENGTH
              ? `<symbol:${sym.length}ch>`
              : sym,
          truncated: sym.length > MAX_DISPLAY_STRING_LENGTH,
        };
      }
      case 'scvString': {
        const str = val.str().toString('utf8');
        if (str.length > MAX_DISPLAY_STRING_LENGTH) {
          return { summary: `<redacted-string:${str.length}ch>`, truncated: true };
        }
        return { summary: JSON.stringify(str), truncated: false };
      }
      case 'scvBytes': {
        const bytes = val.bytes();
        return { summary: `<bytes:${bytes.length}B>`, truncated: false };
      }
      case 'scvAddress': {
        const addr = Address.fromScAddress(val.address()).toString();
        return { summary: addr, truncated: false };
      }
      case 'scvVec': {
        const items = val.vec() ?? [];
        const limited = items.slice(0, MAX_SCVAL_ITEMS);
        let truncated = items.length > MAX_SCVAL_ITEMS;
        const parts = limited.map((item) => {
          const r = summarizeBoundedScVal(item, depth + 1);
          if (r.truncated) truncated = true;
          return r.summary;
        });
        if (items.length > MAX_SCVAL_ITEMS) {
          parts.push(`...+${items.length - MAX_SCVAL_ITEMS}`);
        }
        return { summary: `[${parts.join(', ')}]`, truncated };
      }
      case 'scvMap': {
        const entries = val.map() ?? [];
        const limited = entries.slice(0, MAX_SCVAL_ITEMS);
        let truncated = entries.length > MAX_SCVAL_ITEMS;
        const parts = limited.map((entry) => {
          const k = summarizeBoundedScVal(entry.key(), depth + 1);
          const v = summarizeBoundedScVal(entry.val(), depth + 1);
          if (k.truncated || v.truncated) truncated = true;
          return `${k.summary}: ${v.summary}`;
        });
        if (entries.length > MAX_SCVAL_ITEMS) {
          parts.push(`...+${entries.length - MAX_SCVAL_ITEMS}`);
        }
        return { summary: `{${parts.join(', ')}}`, truncated };
      }
      default:
        return { summary: `<${kind}>`, truncated: false };
    }
  } catch {
    return { summary: `<unreadable:${kind}>`, truncated: true };
  }
}

function tryExtractAddress(val: xdr.ScVal | undefined): string | undefined {
  if (!val || val.switch().name !== 'scvAddress') return undefined;
  try {
    return Address.fromScAddress(val.address()).toString();
  } catch {
    return undefined;
  }
}

function tryExtractIntegerString(val: xdr.ScVal | undefined): string | undefined {
  if (!val) return undefined;
  const kind = val.switch().name;
  if (
    kind === 'scvI128' ||
    kind === 'scvU128' ||
    kind === 'scvI64' ||
    kind === 'scvU64' ||
    kind === 'scvU32' ||
    kind === 'scvI32'
  ) {
    try {
      return String(scValToNative(val));
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function extractSorobanAuthAddresses(
  authEntries: readonly xdr.SorobanAuthorizationEntry[] | undefined,
): string[] {
  if (!authEntries || authEntries.length === 0) return [];
  const addresses: string[] = [];
  for (const entry of authEntries) {
    try {
      const creds = entry.credentials();
      if (creds.switch().name === 'sorobanCredentialsAddress') {
        const addr = Address.fromScAddress(creds.address().address()).toString();
        if (!addresses.includes(addr)) {
          addresses.push(addr);
        }
      }
    } catch {
      // Ignore malformed auth entry address without crashing
    }
  }
  return addresses;
}

/**
 * Walks auth-entry invocation trees (bounded depth/count) and decodes every
 * SEP-41 `transfer(from, to, amount)` the signer is being asked to authorize
 * as a sub-call — e.g. the dispute stake the registry pulls through its
 * configured DisputeToken contract. This is the authoritative token/amount
 * for such sub-calls: it comes from the exact prepared transaction.
 */
function extractAuthorizedTransfers(
  authEntries: readonly xdr.SorobanAuthorizationEntry[] | undefined,
  knownAssets: Readonly<Record<string, KnownAssetInfo>>,
  networkPassphrase: string,
): ExplainedAuthorizedTransfer[] {
  if (!authEntries || authEntries.length === 0) return [];
  const transfers: ExplainedAuthorizedTransfer[] = [];
  const visit = (invocation: xdr.SorobanAuthorizedInvocation, depth: number): void => {
    if (depth > MAX_SCVAL_DEPTH || transfers.length >= MAX_SCVAL_ITEMS) return;
    try {
      const fn = invocation.function();
      if (fn.switch().name === 'sorobanAuthorizedFunctionTypeContractFn') {
        const call = fn.contractFn();
        const functionName = call.functionName().toString('utf8');
        const args = call.args();
        if (functionName === 'transfer' && args.length >= 3) {
          const from = tryExtractAddress(args[0]);
          const to = tryExtractAddress(args[1]);
          const amountRaw = tryExtractIntegerString(args[2]);
          const contractId = Address.fromScAddress(call.contractAddress()).toString();
          if (from && to && amountRaw !== undefined) {
            const assetMeta = resolveContractAsset(contractId, knownAssets, networkPassphrase);
            transfers.push({
              contractId,
              from,
              to,
              transfer: {
                assetCode: assetMeta.assetCode,
                assetId: assetMeta.assetId,
                amountRaw,
                amountFormatted: formatAtomicAmount(amountRaw, assetMeta.decimals),
                decimals: assetMeta.decimals,
                assetSupported: assetMeta.assetSupported,
              },
            });
          }
        }
      }
      for (const sub of invocation.subInvocations()) visit(sub, depth + 1);
    } catch {
      // Ignore a malformed invocation node without crashing the explanation;
      // a stake transfer that cannot be decoded simply is not established,
      // and the preview layer blocks signing in that case.
    }
  };
  for (const entry of authEntries) {
    try {
      visit(entry.rootInvocation(), 0);
    } catch {
      // Ignore malformed auth entry without crashing.
    }
  }
  return transfers;
}

function resolveClassicAsset(
  asset: { isNative?: () => boolean; code?: string; issuer?: string } | undefined,
  knownAssets: Readonly<Record<string, KnownAssetInfo>>,
): { assetCode: string; assetId: string; decimals: number; assetSupported: boolean } {
  if (!asset || (typeof asset.isNative === 'function' && asset.isNative())) {
    const info = knownAssets.native;
    return {
      assetCode: info?.code ?? 'XLM',
      assetId: 'native',
      decimals: info?.decimals ?? 7,
      assetSupported: Boolean(info),
    };
  }
  const code = asset.code ?? 'UNKNOWN';
  const issuer = asset.issuer ?? '';
  const assetId = issuer ? `${code}:${issuer}` : code;
  const info = knownAssets[assetId];
  return {
    assetCode: info?.code ?? code,
    assetId,
    decimals: info?.decimals ?? 7,
    assetSupported: Boolean(info),
  };
}

function resolveContractAsset(
  contractId: string,
  knownAssets: Readonly<Record<string, KnownAssetInfo>>,
  networkPassphrase?: string,
): { assetCode: string; assetId: string; decimals: number; assetSupported: boolean } {
  // The native asset's Stellar Asset Contract is XLM, not an unknown token:
  // a transfer authorized on it (e.g. a dispute stake configured to the
  // native SAC) is established as XLM from the contract id itself.
  if (networkPassphrase) {
    try {
      if (contractId === Asset.native().contractId(networkPassphrase)) {
        return { assetCode: 'XLM', assetId: 'native', decimals: 7, assetSupported: true };
      }
    } catch {
      // Unknown passphrase: fall through to the known-assets table.
    }
  }
  const info = knownAssets[contractId];
  if (info) {
    return {
      assetCode: info.code,
      assetId: contractId,
      decimals: info.decimals,
      assetSupported: true,
    };
  }
  return {
    assetCode: 'UNKNOWN_TOKEN',
    assetId: contractId,
    decimals: 7,
    assetSupported: false,
  };
}

function addSignerRole(
  roles: SignerRoleEntry[],
  seen: Set<string>,
  address: string,
  role: SignerRole,
  connectedAddress: string | undefined,
  operationIndex?: number,
): void {
  const key = `${role}:${address}:${operationIndex ?? ''}`;
  if (seen.has(key)) return;
  seen.add(key);
  roles.push({
    address,
    role,
    isConnectedUser: Boolean(connectedAddress && connectedAddress === address),
    ...(operationIndex !== undefined ? { operationIndex } : {}),
  });
}

function assertAllowedNetwork(
  networkPassphrase: string,
  allowedPassphrases: readonly string[],
): void {
  if (!networkPassphrase.trim() || !allowedPassphrases.includes(networkPassphrase)) {
    throw new TransactionExplanationError(
      'UNSUPPORTED_NETWORK',
      'Refusing to explain transaction for an unsupported Stellar network.',
    );
  }
}

/**
 * Decode a Stellar/Soroban base64 TransactionEnvelope into a bounded,
 * canonically hash-bound explanation model.
 */
export function explainTransactionEnvelope(
  base64Xdr: string,
  options: ExplainTransactionOptions = {},
): TransactionExplanation {
  if (typeof base64Xdr !== 'string' || base64Xdr.trim().length === 0) {
    throw new TransactionExplanationError(
      'INVALID_XDR',
      'Transaction XDR must be a non-empty base64 string.',
    );
  }

  const trimmedXdr = base64Xdr.trim();
  const maxXdrLength = Math.min(
    options.maxXdrLength ?? MAX_XDR_BASE64_LENGTH,
    MAX_XDR_BASE64_LENGTH,
  );
  if (trimmedXdr.length > maxXdrLength) {
    throw new TransactionExplanationError(
      'OVERSIZED_INPUT',
      `Transaction XDR length (${trimmedXdr.length}) exceeds maximum allowed bound (${maxXdrLength}).`,
    );
  }

  const networkPassphrase = options.networkPassphrase ?? PACTUM_NETWORK_PASSPHRASE;
  const allowedPassphrases =
    options.allowedNetworkPassphrases ?? defaultAllowedPassphrases();
  assertAllowedNetwork(networkPassphrase, allowedPassphrases);

  let rawEnvelope: xdr.TransactionEnvelope;
  let parsedTx: Transaction | FeeBumpTransaction;
  try {
    rawEnvelope = xdr.TransactionEnvelope.fromXDR(trimmedXdr, 'base64');
    parsedTx = TransactionBuilder.fromXDR(trimmedXdr, networkPassphrase);
  } catch {
    throw new TransactionExplanationError(
      'INVALID_XDR',
      'Unable to decode Stellar TransactionEnvelope XDR.',
    );
  }

  const knownAssets: Readonly<Record<string, KnownAssetInfo>> = {
    ...DEFAULT_KNOWN_ASSETS,
    ...(options.knownAssets ?? {}),
  };
  const expectedContractIds = new Set(options.expectedContractIds ?? []);
  const connectedAddress = options.signerAddress?.trim() || undefined;
  const maxOperations = Math.min(
    options.maxOperations ?? MAX_OPERATIONS_PER_TX,
    MAX_OPERATIONS_PER_TX,
  );

  let envelopeType: TransactionExplanation['envelopeType'];
  let innerTx: Transaction;
  let feeBump: ExplainedFeeBump | undefined;
  let outerSignatureCount = 0;

  if (parsedTx instanceof FeeBumpTransaction) {
    envelopeType = 'fee_bump';
    innerTx = parsedTx.innerTransaction;
    outerSignatureCount = parsedTx.signatures.length;
    feeBump = {
      feeSource: parsedTx.feeSource,
      maxFeeStroops: String(parsedTx.fee),
      innerTxHash: innerTx.hash().toString('hex'),
      outerSignatureCount,
    };
  } else {
    envelopeType =
      rawEnvelope.switch().name === 'envelopeTypeTxV0' ? 'tx_v0' : 'tx_v1';
    innerTx = parsedTx;
    outerSignatureCount = parsedTx.signatures.length;
  }

  if (innerTx.operations.length === 0) {
    throw new TransactionExplanationError(
      'INVALID_XDR',
      'Transaction contains zero operations.',
    );
  }

  if (innerTx.operations.length > maxOperations) {
    throw new TransactionExplanationError(
      'TOO_MANY_OPERATIONS',
      `Transaction contains ${innerTx.operations.length} operations, exceeding the maximum bound (${maxOperations}).`,
    );
  }

  const txHash = parsedTx.hash().toString('hex');
  const signerRoles: SignerRoleEntry[] = [];
  const seenRoles = new Set<string>();

  addSignerRole(signerRoles, seenRoles, innerTx.source, 'tx_source', connectedAddress);
  if (feeBump) {
    addSignerRole(signerRoles, seenRoles, feeBump.feeSource, 'fee_payer', connectedAddress);
  } else {
    addSignerRole(signerRoles, seenRoles, innerTx.source, 'fee_payer', connectedAddress);
  }

  const operations: ExplainedOperation[] = [];
  const uncertaintyWarnings: string[] = [];
  let hasUnsupportedOperations = false;
  let hasUnsupportedAssets = false;

  // Read raw XDR operations in parallel with SDK operations for exact Soroban host function inspection
  const rawInnerOps: xdr.Operation[] =
    rawEnvelope.switch().name === 'envelopeTypeTxFeeBump'
      ? rawEnvelope.feeBump().tx().innerTx().v1().tx().operations()
      : rawEnvelope.switch().name === 'envelopeTypeTxV0'
        ? rawEnvelope.v0().tx().operations()
        : rawEnvelope.v1().tx().operations();

  innerTx.operations.forEach((op, index) => {
    const opSource = op.source;
    if (opSource) {
      addSignerRole(signerRoles, seenRoles, opSource, 'op_source', connectedAddress, index);
    }

    if (op.type === 'invokeHostFunction') {
      const rawBody = rawInnerOps[index]?.body();
      const invokeOp =
        rawBody?.switch().name === 'invokeHostFunction'
          ? rawBody.invokeHostFunctionOp()
          : undefined;
      const hostFn = invokeOp?.hostFunction();

      if (!invokeOp || !hostFn || hostFn.switch().name !== 'hostFunctionTypeInvokeContract') {
        hasUnsupportedOperations = true;
        const hostFnKind = hostFn ? hostFn.switch().name : 'unknownHostFunction';
        const reason = `Unsupported Soroban host function "${hostFnKind}". Pactum cannot verify the effect of non-contract-call host functions.`;
        uncertaintyWarnings.push(reason);
        operations.push({
          kind: 'unsupported',
          index,
          supported: false,
          operationType: `invokeHostFunction:${hostFnKind}`,
          uncertaintyReason: reason,
          summary: `Unsupported Soroban operation (${hostFnKind})`,
          ...(opSource ? { sourceAccount: opSource } : {}),
        });
        return;
      }

      const invokeArgs = hostFn.invokeContract();
      const contractHash = invokeArgs.contractAddress().contractId();
      if (!(contractHash instanceof Uint8Array) || contractHash.length !== 32) {
        throw new Error('Invalid contract address in transaction envelope');
      }
      const contractId = StrKey.encodeContract(Buffer.from(contractHash));
      const functionName = invokeArgs.functionName().toString('utf8');
      const scArgs = invokeArgs.args();
      const boundedArgs = scArgs.slice(0, MAX_SCVAL_ITEMS).map((a) => summarizeBoundedScVal(a).summary);
      if (scArgs.length > MAX_SCVAL_ITEMS) {
        boundedArgs.push(`...+${scArgs.length - MAX_SCVAL_ITEMS} args`);
      }

      const authAddresses = extractSorobanAuthAddresses(invokeOp.auth());
      const authorizedTransfers = extractAuthorizedTransfers(
        invokeOp.auth(),
        knownAssets,
        networkPassphrase,
      );
      for (const authorized of authorizedTransfers) {
        if (!authorized.transfer.assetSupported) {
          hasUnsupportedAssets = true;
          uncertaintyWarnings.push(
            `Operation #${index} authorizes a transfer on an unrecognized token contract (${authorized.contractId.slice(0, 8)}...${authorized.contractId.slice(-4)}).`,
          );
        }
      }
      for (const authAddr of authAddresses) {
        addSignerRole(
          signerRoles,
          seenRoles,
          authAddr,
          'soroban_authorizer',
          connectedAddress,
          index,
        );
      }

      const expectedContract =
        expectedContractIds.size === 0 || expectedContractIds.has(contractId);
      const knownAction = Object.prototype.hasOwnProperty.call(
        KNOWN_PACT_ACTIONS,
        functionName,
      );
      const actionLabel = KNOWN_PACT_ACTIONS[functionName] ?? `Invoke ${functionName}`;

      if (!expectedContract) {
        uncertaintyWarnings.push(
          `Operation #${index} calls an unexpected contract (${contractId.slice(0, 8)}...${contractId.slice(-4)}).`,
        );
      }

      // Extract transfer/payment semantics for SEP-41 transfer(from, to, amount)
      // or pact funding methods where address/amount arguments are present.
      let sender: string | undefined;
      let recipient: string | undefined;
      let transfer: ExplainedAssetAmount | undefined;

      if (functionName === 'transfer' && scArgs.length >= 3) {
        sender = tryExtractAddress(scArgs[0]);
        recipient = tryExtractAddress(scArgs[1]);
        const amountRaw = tryExtractIntegerString(scArgs[2]);
        if (amountRaw !== undefined) {
          const assetMeta = resolveContractAsset(contractId, knownAssets, networkPassphrase);
          if (!assetMeta.assetSupported) {
            hasUnsupportedAssets = true;
            uncertaintyWarnings.push(
              `Operation #${index} transfers an unrecognized token contract (${contractId.slice(0, 8)}...${contractId.slice(-4)}).`,
            );
          }
          transfer = {
            assetCode: assetMeta.assetCode,
            assetId: assetMeta.assetId,
            amountRaw,
            amountFormatted: formatAtomicAmount(amountRaw, assetMeta.decimals),
            decimals: assetMeta.decimals,
            assetSupported: assetMeta.assetSupported,
          };
        }
      } else if (
        (functionName === 'create_commitment' ||
          functionName === 'create_milestone_commitment' ||
          functionName === 'create_pact') &&
        scArgs.length >= 2
      ) {
        // Args by role: (issuer, counterparty, terms_hash, due_at,
        // resolver, ...). The resolver may be a contract address — it is
        // not an asset contract, and vote_threshold is not an amount.
        // Creating a commitment moves no tokens.
        sender = tryExtractAddress(scArgs[0]);
        recipient = tryExtractAddress(scArgs[1]);
      } else if (
        (functionName === 'fund' || functionName === 'fund_escrow') &&
        scArgs.length >= 2
      ) {
        // Inspect bounded args for address + integer amount hints without assuming private memo fields
        const addresses = scArgs
          .map((a) => tryExtractAddress(a))
          .filter((a): a is string => Boolean(a));
        const amounts = scArgs
          .map((a) => tryExtractIntegerString(a))
          .filter((a): a is string => Boolean(a));
        if (addresses.length >= 1) {
          recipient = addresses[addresses.length - 1];
        }
        if (addresses.length >= 2) {
          sender = addresses[0];
        }
        const assetContractArg = addresses.find((a) => a.startsWith('C'));
        if (assetContractArg && amounts.length >= 1) {
          const assetMeta = resolveContractAsset(assetContractArg, knownAssets, networkPassphrase);
          if (!assetMeta.assetSupported) {
            hasUnsupportedAssets = true;
            uncertaintyWarnings.push(
              `Operation #${index} references an unrecognized asset contract (${assetContractArg.slice(0, 8)}...${assetContractArg.slice(-4)}).`,
            );
          }
          transfer = {
            assetCode: assetMeta.assetCode,
            assetId: assetMeta.assetId,
            amountRaw: amounts[amounts.length - 1],
            amountFormatted: formatAtomicAmount(
              amounts[amounts.length - 1],
              assetMeta.decimals,
            ),
            decimals: assetMeta.decimals,
            assetSupported: assetMeta.assetSupported,
          };
        }
      }

      const summary = transfer?.amountFormatted
        ? `${actionLabel} (${transfer.amountFormatted} ${transfer.assetCode}${recipient ? ` to ${recipient.slice(0, 6)}...${recipient.slice(-4)}` : ''})`
        : `${actionLabel} on contract ${contractId.slice(0, 6)}...${contractId.slice(-4)}`;

      operations.push({
        kind: 'contract_call',
        index,
        supported: true,
        contractId,
        expectedContract,
        functionName,
        knownAction,
        actionLabel,
        summary,
        argsSummary: boundedArgs,
        ...(recipient ? { recipient } : {}),
        ...(sender ? { sender } : {}),
        ...(transfer ? { transfer } : {}),
        ...(authorizedTransfers.length > 0 ? { authorizedTransfers } : {}),
        authorizers: authAddresses,
        ...(opSource ? { sourceAccount: opSource } : {}),
      });
      return;
    }

    if (op.type === 'payment') {
      const assetMeta = resolveClassicAsset(op.asset, knownAssets);
      if (!assetMeta.assetSupported) {
        hasUnsupportedAssets = true;
        uncertaintyWarnings.push(
          `Operation #${index} pays with an unrecognized asset (${assetMeta.assetId}).`,
        );
      }
      const transfer: ExplainedAssetAmount = {
        assetCode: assetMeta.assetCode,
        assetId: assetMeta.assetId,
        amountRaw: op.amount,
        amountFormatted: op.amount,
        decimals: assetMeta.decimals,
        assetSupported: assetMeta.assetSupported,
      };
      operations.push({
        kind: 'payment',
        index,
        supported: true,
        operationType: 'payment',
        recipient: op.destination,
        transfer,
        summary: `Send ${op.amount} ${assetMeta.assetCode} to ${op.destination.slice(0, 6)}...${op.destination.slice(-4)}`,
        ...(opSource ? { sourceAccount: opSource } : {}),
      });
      return;
    }

    if (op.type === 'createAccount') {
      const assetMeta = resolveClassicAsset(undefined, knownAssets);
      const transfer: ExplainedAssetAmount = {
        assetCode: assetMeta.assetCode,
        assetId: assetMeta.assetId,
        amountRaw: op.startingBalance,
        amountFormatted: op.startingBalance,
        decimals: assetMeta.decimals,
        assetSupported: assetMeta.assetSupported,
      };
      operations.push({
        kind: 'payment',
        index,
        supported: true,
        operationType: 'createAccount',
        recipient: op.destination,
        transfer,
        summary: `Create account ${op.destination.slice(0, 6)}...${op.destination.slice(-4)} with ${op.startingBalance} ${assetMeta.assetCode}`,
        ...(opSource ? { sourceAccount: opSource } : {}),
      });
      return;
    }

    // Preserve unsupported-operation uncertainty explicitly
    hasUnsupportedOperations = true;
    const reason = `Unsupported Stellar operation "${op.type}". Pactum cannot guarantee its side effects; review carefully before authorizing.`;
    uncertaintyWarnings.push(reason);
    operations.push({
      kind: 'unsupported',
      index,
      supported: false,
      operationType: op.type,
      uncertaintyReason: reason,
      summary: `Unsupported operation: ${op.type}`,
      ...(opSource ? { sourceAccount: opSource } : {}),
    });
  });

  const canAutoApprove =
    !hasUnsupportedOperations &&
    !hasUnsupportedAssets &&
    uncertaintyWarnings.length === 0;

  const timeBounds =
    innerTx.timeBounds !== undefined
      ? {
          minTime: String(innerTx.timeBounds.minTime),
          maxTime: String(innerTx.timeBounds.maxTime),
        }
      : undefined;

  const opSummaries = operations.map((o) => o.summary).join('; ');
  const summary = feeBump
    ? `Fee-bump (${feeBump.maxFeeStroops} stroops max) wrapping: ${opSummaries}`
    : opSummaries;

  return {
    envelopeType,
    txHash,
    networkPassphrase,
    sourceAccount: innerTx.source,
    sequence: String(innerTx.sequence),
    feeStroops: String(innerTx.fee),
    ...(timeBounds ? { timeBounds } : {}),
    memoType: innerTx.memo.type,
    signatureCount: outerSignatureCount,
    ...(feeBump ? { feeBump } : {}),
    operations,
    signerRoles,
    hasUnsupportedOperations,
    hasUnsupportedAssets,
    uncertaintyWarnings,
    canAutoApprove,
    summary,
  };
}

/**
 * Fail-closed verification that a decoded transaction explanation matches the
 * canonical user intent before any wallet signs or submits.
 *
 * Throws {@link TransactionExplanationError} with code `'INTENT_MISMATCH'` or
 * `'UNSUPPORTED_OPERATION'` on any divergence.
 */
export function assertExplanationMatchesIntent(
  explanation: TransactionExplanation,
  expected: ExpectedTransactionIntent,
): void {
  if (
    !expected.allowUnsupportedOperations &&
    explanation.hasUnsupportedOperations
  ) {
    throw new TransactionExplanationError(
      'UNSUPPORTED_OPERATION',
      'Refusing to authorize transaction containing unsupported operations with uncertain effects.',
    );
  }

  if (!expected.allowUnsupportedAssets && explanation.hasUnsupportedAssets) {
    throw new TransactionExplanationError(
      'INTENT_MISMATCH',
      'Refusing to authorize transaction referencing an unsupported asset.',
    );
  }

  if (expected.txHash && explanation.txHash !== expected.txHash) {
    throw new TransactionExplanationError(
      'INTENT_MISMATCH',
      'Canonical transaction hash does not match the displayed transaction intent.',
    );
  }

  if (
    expected.networkPassphrase &&
    explanation.networkPassphrase !== expected.networkPassphrase
  ) {
    throw new TransactionExplanationError(
      'INTENT_MISMATCH',
      'Transaction network does not match the expected Stellar network.',
    );
  }

  if (
    expected.expectedSequence !== undefined &&
    explanation.sequence !== expected.expectedSequence
  ) {
    throw new TransactionExplanationError(
      'INTENT_MISMATCH',
      `Stale transaction sequence: expected ${expected.expectedSequence}, found ${explanation.sequence}.`,
    );
  }

  if (expected.signerAddress) {
    const involvesSigner = explanation.signerRoles.some(
      (r) => r.address === expected.signerAddress,
    );
    if (!involvesSigner) {
      throw new TransactionExplanationError(
        'INTENT_MISMATCH',
        'Connected signer is not an authorized signer or source account in this transaction.',
      );
    }
  }

  if (expected.contractId || expected.functionName) {
    const matchingCall = explanation.operations.find(
      (op): op is ExplainedSorobanCall =>
        op.kind === 'contract_call' &&
        (!expected.contractId || op.contractId === expected.contractId) &&
        (!expected.functionName || op.functionName === expected.functionName),
    );
    if (!matchingCall) {
      throw new TransactionExplanationError(
        'INTENT_MISMATCH',
        'Canonical transaction does not contain the expected Soroban contract call.',
      );
    }
  }

  if (expected.recipient || expected.assetId || expected.amountRaw) {
    const matchingTransfer = explanation.operations.find((op) => {
      if (op.kind === 'unsupported') return false;
      const recipientOk = !expected.recipient || op.recipient === expected.recipient;
      const assetOk = !expected.assetId || op.transfer?.assetId === expected.assetId;
      const amountOk = !expected.amountRaw || op.transfer?.amountRaw === expected.amountRaw;
      return recipientOk && assetOk && amountOk;
    });
    if (!matchingTransfer) {
      throw new TransactionExplanationError(
        'INTENT_MISMATCH',
        'Canonical transaction asset, amount, or recipient differs from the displayed intent.',
      );
    }
  }
}
