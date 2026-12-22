/**
 * Application error and retry boundaries (PACT-111 / #453).
 *
 * One place decides, for any failure, what the user is told and what they may
 * do next. The deciding question is whether repeating the work is safe:
 *
 * - A failed read can be repeated: nothing changed, so it is retried
 *   automatically (transient failures only) and offered as "Try again".
 * - A money action (a transaction that can move funds or change an agreement)
 *   is never repeated automatically. When it failed before it reached the
 *   network the user may sign again. When it may have reached the network the
 *   outcome is unknown, and the only offer is to check its status first, so a
 *   second payment cannot be signed while the first may still land.
 *
 * Every descriptor carries a support reference the user can quote. The same
 * reference goes to the error reporters with a redacted diagnostic, so support
 * can find the failure without the report holding agreement terms, keys or
 * addresses.
 */

import { decodeRegistryContractError, sanitizeErrorMessage } from '../../lib/errors';
import { moneyActionInfo, type MoneyActionStage } from './moneyAction';

/** What kind of failure this was, as far as the user needs to know. */
export type AppErrorCategory =
  'rpc' | 'provider' | 'unavailable' | 'contract' | 'validation' | 'unknown';

/** Whether the failed work only read state or could move funds. */
export type OperationKind = 'read' | 'money-action';

/** What the user may do next. */
export type RecoveryAction =
  /** Safe: repeat the read. */
  | 'retry-read'
  /** Nothing reached the network; the user may sign the action again. */
  | 'retry-action'
  /** The outcome is unknown; check its status before any new action. */
  | 'reconcile'
  /** Reconnect or unlock the wallet, then try again. */
  | 'reconnect-wallet'
  /** Repeating would fail the same way; change the input or contact support. */
  | 'none';

export interface AppErrorContext {
  kind: OperationKind;
  /** Short, non-private label of the work, e.g. "Raise dispute". */
  operation: string;
  /** Fixes the reference, for tests and for re-rendering the same failure. */
  supportReference?: string;
}

export interface AppErrorDescriptor {
  category: AppErrorCategory;
  kind: OperationKind;
  operation: string;
  recovery: RecoveryAction;
  title: string;
  message: string;
  nextStep: string;
  supportReference: string;
  /** Public transaction hash, when one exists. Lets support and the user look it up. */
  txHash: string | null;
  /** Unix seconds after which an unconfirmed transaction can no longer land, or null. */
  validUntil: number | null;
  /** Latest ledger sequence known just before sending, or null. */
  submittedLedger: number | null;
}

/** Redacted, structured record sent to error reporters with the reference. */
export interface SupportDiagnostic {
  supportReference: string;
  category: AppErrorCategory;
  kind: OperationKind;
  operation: string;
  recovery: RecoveryAction;
  stage: MoneyActionStage | null;
  txHash: string | null;
  /** The error's class name, when it is a plain identifier. */
  errorName: string;
  /** HTTP status the error carried, if any. */
  httpStatus: number | null;
  /** The error's code, when it is a plain identifier such as `ECONNRESET`. */
  errorCode: string | null;
}

// Crockford base32 without I, L, O and U, so a reference read aloud is unambiguous.
const REFERENCE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const REFERENCE_SHAPE = /^PCT-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/;

/** A new support reference such as `PCT-7K2Q-9XMD`. */
export function createSupportReference(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  const chars = Array.from(bytes, (byte) => REFERENCE_ALPHABET[byte % REFERENCE_ALPHABET.length]);
  return `PCT-${chars.slice(0, 4).join('')}-${chars.slice(4).join('')}`;
}

/** True for a string shaped like {@link createSupportReference}'s output. */
export function isSupportReference(value: string): boolean {
  return REFERENCE_SHAPE.test(value);
}

const TX_HASH_PATTERN = /\b([0-9a-f]{64})\b/i;
const CONTRACT_ERROR_PATTERN = /Error\(Contract,\s*#\d+\)/i;
const SIGNATURE_DECLINED =
  /\b(cancel(?:l)?ed|denied|declined|rejected by (?:the )?user|user rejected|user declined)\b/i;
const WALLET_UNREACHABLE =
  /(not installed|no wallet|wallet is locked|wallet locked|not connected|connect a (?:stellar )?wallet|please connect|freighter is not|unlock)/i;
const UNAVAILABLE =
  /(failed to fetch|networkerror|network error|network request failed|load failed|offline|econnrefused|enotfound|econnreset|service unavailable|bad gateway|gateway timeout|failed to load|dynamically imported module|remoteentry)/i;
const RPC =
  /(soroban rpc|\brpc\b|try_again_later|timed out|timeout|rate limit|too many requests|jsonrpc|all .*endpoints)/i;

type ErrorFields = {
  message: string;
  /** Underlying error text carried by a wrapper such as SorobanSimulationError. */
  raw: string;
  name: string;
  status: number | null;
  code: string | null;
  retryable: boolean | null;
};

function readFields(error: unknown): ErrorFields {
  if (typeof error === 'string') {
    return { message: error, raw: '', name: 'Error', status: null, code: null, retryable: null };
  }
  if (typeof error !== 'object' || error === null) {
    return { message: '', raw: '', name: 'Error', status: null, code: null, retryable: null };
  }
  const record = error as Record<string, unknown>;
  const status =
    typeof record.status === 'number'
      ? record.status
      : typeof record.statusCode === 'number'
        ? record.statusCode
        : null;
  const decoded = record.decodedXdrError as Record<string, unknown> | undefined;
  return {
    message: typeof record.message === 'string' ? record.message : '',
    raw:
      typeof record.rawError === 'string'
        ? record.rawError
        : typeof decoded?.rawError === 'string'
          ? decoded.rawError
          : '',
    name: typeof record.name === 'string' ? record.name : 'Error',
    status,
    code: typeof record.code === 'string' ? record.code : null,
    retryable: typeof record.retryable === 'boolean' ? record.retryable : null,
  };
}

function isOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

/** The category of `error`, without building a descriptor or a reference. */
export function categorizeError(error: unknown): AppErrorCategory {
  const fields = readFields(error);
  const text = `${fields.name} ${fields.message}`;

  // A request the app itself cancelled says nothing about the wallet.
  if (fields.code === 'ABORTED') return 'unknown';
  if (SIGNATURE_DECLINED.test(text) || WALLET_UNREACHABLE.test(text)) return 'provider';
  if (CONTRACT_ERROR_PATTERN.test(text)) return 'contract';
  if (fields.name === 'SorobanSimulationError') {
    // Any failure during simulation is wrapped in this class. Only a contract
    // or host error is the contract's answer; a network failure is not.
    const raw = `${fields.raw} ${fields.message}`;
    if (!UNAVAILABLE.test(raw) && !RPC.test(raw)) return 'contract';
  }
  if (fields.code === 'VALIDATION' || fields.status === 400 || fields.status === 422) {
    return 'validation';
  }
  if (
    isOffline() ||
    fields.code === 'NETWORK' ||
    fields.status === 502 ||
    fields.status === 503 ||
    fields.status === 504 ||
    (error instanceof TypeError && /fetch/i.test(fields.message)) ||
    UNAVAILABLE.test(text)
  ) {
    return 'unavailable';
  }
  if (
    fields.code === 'TIMEOUT' ||
    fields.status === 408 ||
    fields.status === 429 ||
    RPC.test(text)
  ) {
    return 'rpc';
  }
  return 'unknown';
}

/** Maximum automatic retries of one failed read. Money actions get none. */
export const MAX_READ_RETRIES = 2;

/**
 * TanStack Query `retry` for reads: repeat only failures that a second try can
 * fix (RPC, unavailable, unknown), and respect an error's own `retryable`
 * flag. Validation, contract, wallet and other 4xx failures are not retried.
 */
export function shouldRetryRead(failureCount: number, error: unknown): boolean {
  if (failureCount >= MAX_READ_RETRIES) return false;
  const fields = readFields(error);
  if (fields.retryable !== null) return fields.retryable;
  if (
    fields.status !== null &&
    fields.status >= 400 &&
    fields.status < 500 &&
    fields.status !== 408 &&
    fields.status !== 429
  ) {
    return false;
  }
  const category = categorizeError(error);
  return category === 'rpc' || category === 'unavailable' || category === 'unknown';
}

/** Backoff between read retries: 1 s, 2 s, 4 s, capped at 8 s. */
export function readRetryDelay(attemptIndex: number): number {
  return Math.min(1000 * 2 ** Math.max(0, attemptIndex), 8000);
}

type Copy = { title: string; message: string; nextStep: string };

const READ_COPY: Record<AppErrorCategory, Copy> = {
  rpc: {
    title: 'Stellar network is not responding',
    message: 'The Soroban RPC node did not answer in time or is busy.',
    nextStep: 'Try again in a moment. Your agreements are unchanged.',
  },
  provider: {
    title: 'Wallet needs attention',
    message: 'Your wallet did not respond or is not connected.',
    nextStep: 'Unlock or reconnect your wallet, then try again.',
  },
  unavailable: {
    title: 'Service unavailable',
    message: 'Pactum could not reach the service. You may be offline, or it may be deploying.',
    nextStep: 'Check your connection and try again. Your agreements are unchanged.',
  },
  contract: {
    title: 'The contract refused the request',
    message: 'The Pactum contract rejected this request.',
    nextStep: 'Check the details. Trying again unchanged will fail the same way.',
  },
  validation: {
    title: 'Request not accepted',
    message: 'Some details were not accepted.',
    nextStep: 'Correct the details and try again.',
  },
  unknown: {
    title: 'Something went wrong',
    message: 'This view could not be loaded.',
    nextStep: 'Try again. If it keeps failing, contact support with the reference below.',
  },
};

const RECONCILE_COPY: Copy = {
  title: 'Transaction status unknown',
  message:
    'Your transaction may have reached the Stellar network, but Pactum could not confirm the result. It may still complete.',
  nextStep:
    'Check its status before doing anything else. Do not sign a new transaction until the status is known.',
};

function moneyCopy(category: AppErrorCategory, recovery: RecoveryAction): Copy {
  if (recovery === 'reconcile') return RECONCILE_COPY;
  switch (category) {
    case 'provider':
      return recovery === 'reconnect-wallet'
        ? {
            title: 'Wallet needs attention',
            message: 'Your wallet is not connected or is locked. Nothing was sent.',
            nextStep: 'Unlock or reconnect your wallet, then try again.',
          }
        : {
            title: 'Signature cancelled',
            message: 'The transaction was not signed, so nothing was sent and no funds moved.',
            nextStep: 'Try again when you are ready to sign.',
          };
    case 'contract':
      return {
        title: 'The contract refused the transaction',
        message: 'The Pactum contract rejected this action. It was not applied.',
        nextStep: 'Check the agreement state and details before trying again.',
      };
    case 'validation':
      return {
        title: 'Transaction not accepted',
        message: 'Some details were not accepted. Nothing was sent.',
        nextStep: 'Correct the details and try again.',
      };
    case 'rpc':
      return {
        title: 'Stellar network is not responding',
        message: 'The Soroban RPC node failed before the transaction was sent. No funds moved.',
        nextStep: 'Try again in a moment.',
      };
    case 'unavailable':
      return {
        title: 'Service unavailable',
        message: 'Pactum could not reach the network before sending. No funds moved.',
        nextStep: 'Check your connection and try again.',
      };
    case 'unknown':
      return {
        title: 'Transaction not sent',
        message: 'The transaction failed before it was sent. No funds moved.',
        nextStep: 'Try again. If it keeps failing, contact support with the reference below.',
      };
  }
}

function moneyRecovery(
  category: AppErrorCategory,
  stage: MoneyActionStage | null,
  hasHash: boolean,
  walletUnreachable: boolean,
): RecoveryAction {
  // The transaction left the browser and no definite answer came back.
  if (stage === 'submit' || stage === 'confirm') return 'reconcile';
  // A wallet that declined or could not sign sent nothing.
  if (category === 'provider') return walletUnreachable ? 'reconnect-wallet' : 'retry-action';
  if (category === 'contract' || category === 'validation') {
    return stage === 'rejected' ? 'retry-action' : 'none';
  }
  if (stage === 'prepare' || stage === 'sign' || stage === 'rejected') return 'retry-action';
  // No stage was recorded, so it is not known whether anything was sent.
  // Fail safe: a hash means it was built and possibly sent; without stage
  // information an RPC or unknown failure is treated the same way.
  return hasHash || category === 'rpc' || category === 'unavailable' || category === 'unknown'
    ? 'reconcile'
    : 'retry-action';
}

/**
 * Describes `error` for display: category, recovery, copy and a support
 * reference. The message never includes the raw error text.
 */
export function classifyAppError(error: unknown, context: AppErrorContext): AppErrorDescriptor {
  const category = categorizeError(error);
  const fields = readFields(error);
  const info = moneyActionInfo(error);
  const txHash = info?.txHash ?? TX_HASH_PATTERN.exec(fields.message)?.[1]?.toLowerCase() ?? null;
  const supportReference = context.supportReference ?? createSupportReference();

  if (context.kind === 'read') {
    const recovery: RecoveryAction =
      category === 'provider'
        ? 'reconnect-wallet'
        : category === 'contract' || category === 'validation'
          ? 'none'
          : 'retry-read';
    const copy = READ_COPY[category];
    return {
      category,
      kind: 'read',
      operation: context.operation,
      recovery,
      title: copy.title,
      message: category === 'contract' ? decodeRegistryContractError(error) : copy.message,
      nextStep: copy.nextStep,
      supportReference,
      txHash,
      validUntil: null,
      submittedLedger: null,
    };
  }

  const recovery = moneyRecovery(
    category,
    info?.stage ?? null,
    txHash !== null,
    WALLET_UNREACHABLE.test(`${fields.name} ${fields.message}`),
  );
  const copy = moneyCopy(category, recovery);
  const contractDetail =
    category === 'contract' && recovery !== 'reconcile' ? decodeRegistryContractError(error) : null;
  return {
    category,
    kind: 'money-action',
    operation: context.operation,
    recovery,
    title: copy.title,
    message:
      contractDetail && contractDetail !== 'Transaction Failed'
        ? `${copy.message} Reason: ${contractDetail}.`
        : copy.message,
    nextStep: copy.nextStep,
    supportReference,
    txHash,
    validUntil: info?.validUntil ?? null,
    submittedLedger: info?.submittedLedger ?? null,
  };
}

const ADDRESS_PATTERN = /\b[GCMS][A-Z2-7]{55}\b/g;
const MAX_DETAIL_LENGTH = 300;

/** Removes keys, addresses and long hex from free text, and caps its length. */
export function redactDiagnosticText(text: string): string {
  const redacted = sanitizeErrorMessage(text).replace(ADDRESS_PATTERN, '[REDACTED_ACCOUNT]');
  return redacted.length > MAX_DETAIL_LENGTH
    ? `${redacted.slice(0, MAX_DETAIL_LENGTH)}…`
    : redacted;
}

// Only short code identifiers pass into a diagnostic, never prose.
const DIAGNOSTIC_IDENTIFIER = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;

/**
 * The record that goes to error reporters: the reference, category,
 * operation, stage and public transaction hash, plus the error's class name,
 * HTTP status and code when those are plain identifiers. The error's message
 * is never included, because ordinary text in it can carry agreement terms.
 */
export function toSupportDiagnostic(
  descriptor: AppErrorDescriptor,
  error: unknown,
): SupportDiagnostic {
  const fields = readFields(error);
  return {
    supportReference: descriptor.supportReference,
    category: descriptor.category,
    kind: descriptor.kind,
    operation: descriptor.operation,
    recovery: descriptor.recovery,
    stage: moneyActionInfo(error)?.stage ?? null,
    txHash: descriptor.txHash,
    errorName: DIAGNOSTIC_IDENTIFIER.test(fields.name) ? fields.name : 'Error',
    httpStatus: fields.status,
    errorCode: fields.code !== null && DIAGNOSTIC_IDENTIFIER.test(fields.code) ? fields.code : null,
  };
}
