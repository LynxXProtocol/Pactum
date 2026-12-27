import { createHash } from 'node:crypto';
import type { scValToNative as ScValToNative, xdr as ScValXdr } from '@stellar/stellar-sdk' with {
  'resolution-mode': 'import',
};
import { isPactId } from '@pactum/domain';
import { LedgerEvent } from '../types';
import {
  CanonicalPaymentEvent,
  DecodedProviderPaymentEvent,
  DecodedRegistryPaymentEvent,
  PROVIDER_ESCROW_EVENT_KINDS,
  PROVIDER_EVENT_SCHEMA_VERSION,
  PaymentEventAsset,
  PaymentEventDecodeError,
  ProviderEscrowEventKind,
  REGISTRY_EVENT_SCHEMA_VERSION,
  REGISTRY_EVENT_TOPIC,
  REGISTRY_EVENT_VERSION,
  REGISTRY_SETTLEMENT_KINDS,
  RegistrySettlementKind,
} from './types';

interface ScValDecoder {
  scValToNative: typeof ScValToNative;
  xdr: typeof ScValXdr;
}

let decoderPromise: Promise<ScValDecoder> | null = null;

function getScValDecoder(): Promise<ScValDecoder> {
  decoderPromise ??= import('@stellar/stellar-sdk') as Promise<ScValDecoder>;
  return decoderPromise;
}

async function decodeBase64ScVal(encoded: string): Promise<unknown> {
  const { scValToNative, xdr } = await getScValDecoder();
  return scValToNative(xdr.ScVal.fromXDR(encoded, 'base64'));
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STELLAR_PARTY_PATTERN = /^[GC][A-Z2-7]{55}$/;
const CONTRACT_ADDRESS_PATTERN = /^C[A-Z2-7]{55}$/;
const UINT_DECIMAL_PATTERN = /^(0|[1-9]\d*)$/;
const IDENTITY_SEGMENT_PATTERN = /^[A-Za-z0-9:_.-]{1,128}$/;

function parseUintString(value: unknown): string | null {
  if (typeof value === 'bigint') {
    return value >= 0n ? value.toString() : null;
  }
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0) return null;
    return String(value);
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return UINT_DECIMAL_PATTERN.test(trimmed) ? trimmed : null;
  }
  return null;
}

function assertValidPactId(raw: unknown): string {
  const asUint = parseUintString(raw);
  if (asUint !== null) return asUint;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (isPactId(trimmed) || UUID_PATTERN.test(trimmed)) {
      return trimmed;
    }
  }
  throw new PaymentEventDecodeError('INVALID_PACT_REFERENCE', 'Event carries an invalid pactId.');
}

function assertValidIdentitySegment(raw: unknown, field: string): string {
  if (typeof raw === 'bigint' && raw >= 0n) return raw.toString();
  if (typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0) return String(raw);
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (IDENTITY_SEGMENT_PATTERN.test(trimmed)) return trimmed;
  }
  throw new PaymentEventDecodeError(
    'INVALID_EVENT_IDENTITY',
    `Event carries an invalid ${field}.`,
  );
}

function assertValidLedgerSequence(raw: unknown): number {
  if (typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0) return raw;
  throw new PaymentEventDecodeError(
    'MALFORMED_EVENT_PAYLOAD',
    'Event requires a positive integer ledgerSequence.',
  );
}

function assertValidAmountStroops(raw: unknown): string {
  const parsed = parseUintString(raw);
  if (parsed === null) {
    throw new PaymentEventDecodeError(
      'MALFORMED_EVENT_PAYLOAD',
      'Event amountStroops must be a non-negative integer.',
    );
  }
  return parsed;
}

function normalizeAsset(raw: unknown): PaymentEventAsset | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) {
      throw new PaymentEventDecodeError('MALFORMED_EVENT_PAYLOAD', 'Asset string cannot be empty.');
    }
    return { code: trimmed, issuer: null };
  }
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    const record = raw as Record<string, unknown>;
    if (typeof record.code !== 'string' || record.code.trim().length === 0) {
      throw new PaymentEventDecodeError('MALFORMED_EVENT_PAYLOAD', 'Asset code is required.');
    }
    const issuer =
      record.issuer === undefined || record.issuer === null
        ? null
        : typeof record.issuer === 'string' && STELLAR_PARTY_PATTERN.test(record.issuer)
          ? record.issuer
          : (() => {
              throw new PaymentEventDecodeError(
                'MALFORMED_EVENT_PAYLOAD',
                'Asset issuer must be a valid Stellar address.',
              );
            })();
    return { code: record.code.trim(), issuer };
  }
  throw new PaymentEventDecodeError('MALFORMED_EVENT_PAYLOAD', 'Malformed asset field.');
}

function computePayloadDigest(fields: Record<string, unknown>): string {
  const canonical = JSON.stringify(fields, Object.keys(fields).sort());
  return createHash('sha256').update(canonical).digest('hex');
}

function toRegistryKind(value: unknown): RegistrySettlementKind {
  if (typeof value === 'number' && Number.isInteger(value)) {
    const kind = REGISTRY_SETTLEMENT_KINDS[value];
    if (kind) return kind;
  }
  if (typeof value === 'bigint') {
    const idx = Number(value);
    if (Number.isInteger(idx) && REGISTRY_SETTLEMENT_KINDS[idx]) {
      return REGISTRY_SETTLEMENT_KINDS[idx];
    }
  }
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if ((REGISTRY_SETTLEMENT_KINDS as readonly string[]).includes(normalized)) {
      return normalized as RegistrySettlementKind;
    }
  }
  throw new PaymentEventDecodeError(
    'MALFORMED_EVENT_PAYLOAD',
    'Unsupported or invalid registry settlement kind.',
  );
}

function toProviderKind(value: unknown): ProviderEscrowEventKind {
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if ((PROVIDER_ESCROW_EVENT_KINDS as readonly string[]).includes(normalized)) {
      return normalized as ProviderEscrowEventKind;
    }
  }
  throw new PaymentEventDecodeError(
    'MALFORMED_EVENT_PAYLOAD',
    'Unsupported or invalid provider escrow event kind.',
  );
}

export interface DecodePaymentEventContext {
  readonly ledgerSequence: number;
  readonly ledgerHash?: string;
  readonly txHash?: string;
  /** Defaults to true for finalized ledger events; must be explicitly true for provider payloads. */
  readonly confirmed?: boolean;
}

/**
 * Decodes a Soroban XDR `stlmtv1` event (`contracts/registry/src/events.rs`)
 * or a normalized structured `stlmtv1` registry event object.
 */
export async function decodeRegistrySettlementEvent(
  raw: LedgerEvent | Record<string, unknown>,
  context: DecodePaymentEventContext,
): Promise<DecodedRegistryPaymentEvent> {
  const ledgerSequence = assertValidLedgerSequence(context.ledgerSequence);
  if (context.confirmed === false) {
    throw new PaymentEventDecodeError(
      'UNCONFIRMED_EVENT',
      'Unconfirmed registry events cannot be projected.',
    );
  }

  const candidate =
    'payload' in raw && raw.payload && typeof raw.payload === 'object'
      ? (raw.payload as Record<string, unknown>)
      : (raw as Record<string, unknown>);

  let version: unknown;
  let pactIdRaw: unknown;
  let operationIdRaw: unknown;
  let kindRaw: unknown;
  let amountRaw: unknown;
  let assetRaw: unknown;
  let networkRaw: unknown;
  let txHash: string | undefined = context.txHash;

  if (Array.isArray(candidate.topic)) {
    const topics = candidate.topic;
    if (topics.length !== 3 || typeof topics[0] !== 'string') {
      throw new PaymentEventDecodeError(
        'MALFORMED_EVENT_PAYLOAD',
        'Registry stlmtv1 event requires 3 encoded topic entries.',
      );
    }

    let topicSymbol: unknown;
    let topicPactId: unknown;
    let topicOpId: unknown;
    try {
      topicSymbol = await decodeBase64ScVal(topics[0]);
      topicPactId =
        typeof topics[1] === 'string' ? await decodeBase64ScVal(topics[1]) : topics[1];
      topicOpId =
        typeof topics[2] === 'string' ? await decodeBase64ScVal(topics[2]) : topics[2];
    } catch {
      throw new PaymentEventDecodeError(
        'MALFORMED_EVENT_PAYLOAD',
        'Failed to decode registry event topics.',
      );
    }

    if (typeof topicSymbol !== 'string' || !topicSymbol.startsWith('stlmt')) {
      throw new PaymentEventDecodeError(
        'MALFORMED_EVENT_PAYLOAD',
        'Event topic is not a registry settlement lifecycle event.',
      );
    }
    if (topicSymbol !== REGISTRY_EVENT_TOPIC) {
      throw new PaymentEventDecodeError(
        'UNSUPPORTED_EVENT_VERSION',
        `Unsupported registry settlement topic version: ${topicSymbol}.`,
      );
    }

    if (typeof candidate.value !== 'string') {
      throw new PaymentEventDecodeError(
        'MALFORMED_EVENT_PAYLOAD',
        'Registry stlmtv1 event requires base64 ScVal value.',
      );
    }

    let decodedValue: unknown;
    try {
      decodedValue = await decodeBase64ScVal(candidate.value);
    } catch {
      throw new PaymentEventDecodeError(
        'MALFORMED_EVENT_PAYLOAD',
        'Failed to decode registry stlmtv1 payload value.',
      );
    }

    if (!Array.isArray(decodedValue) || decodedValue.length < 7) {
      throw new PaymentEventDecodeError(
        'MALFORMED_EVENT_PAYLOAD',
        'Registry stlmtv1 payload vector is truncated.',
      );
    }

    version = decodedValue[0];
    pactIdRaw = decodedValue[1];
    operationIdRaw = decodedValue[2];
    kindRaw = decodedValue[3];
    amountRaw = decodedValue[4];

    const topicPact = assertValidPactId(topicPactId);
    const bodyPact = assertValidPactId(pactIdRaw);
    if (topicPact !== bodyPact) {
      throw new PaymentEventDecodeError(
        'INVALID_PACT_REFERENCE',
        'Registry event topic pact_id does not match payload pact_id.',
      );
    }

    const topicOp = assertValidIdentitySegment(topicOpId, 'operationId');
    const bodyOp = assertValidIdentitySegment(operationIdRaw, 'operationId');
    if (topicOp !== bodyOp) {
      throw new PaymentEventDecodeError(
        'INVALID_EVENT_IDENTITY',
        'Registry event topic operation_id does not match payload operation_id.',
      );
    }

    let cursor = 5;
    const hasAsset = decodedValue[cursor++];
    if (hasAsset === 1) {
      assetRaw = decodedValue[cursor++];
    } else if (hasAsset !== 0) {
      throw new PaymentEventDecodeError(
        'MALFORMED_EVENT_PAYLOAD',
        'Invalid asset presence discriminant in stlmtv1 payload.',
      );
    }

    if (cursor < decodedValue.length) {
      const hasNetwork = decodedValue[cursor++];
      if (hasNetwork === 1) {
        const netVal = decodedValue[cursor++];
        if (netVal instanceof Uint8Array) {
          networkRaw = Buffer.from(netVal).toString('hex');
        } else if (typeof netVal === 'string') {
          networkRaw = netVal;
        }
      } else if (hasNetwork !== 0) {
        throw new PaymentEventDecodeError(
          'MALFORMED_EVENT_PAYLOAD',
          'Invalid network presence discriminant in stlmtv1 payload.',
        );
      }
    }
  } else {
    if (candidate.confirmed === false) {
      throw new PaymentEventDecodeError(
        'UNCONFIRMED_EVENT',
        'Unconfirmed registry events cannot be projected.',
      );
    }
    if (
      candidate.schemaVersion !== undefined &&
      candidate.schemaVersion !== REGISTRY_EVENT_SCHEMA_VERSION
    ) {
      throw new PaymentEventDecodeError(
        'UNSUPPORTED_EVENT_VERSION',
        `Unsupported registry schemaVersion: ${String(candidate.schemaVersion)}.`,
      );
    }
    version = candidate.version ?? REGISTRY_EVENT_VERSION;
    pactIdRaw = candidate.pactId ?? candidate.pact_id;
    operationIdRaw = candidate.operationId ?? candidate.operation_id;
    kindRaw = candidate.kind;
    amountRaw = candidate.amountStroops ?? candidate.amount;
    assetRaw = candidate.asset;
    networkRaw = candidate.network;
    if (typeof candidate.txHash === 'string') txHash = candidate.txHash;
  }

  const numericVersion = typeof version === 'bigint' ? Number(version) : version;
  if (numericVersion !== REGISTRY_EVENT_VERSION) {
    throw new PaymentEventDecodeError(
      'UNSUPPORTED_EVENT_VERSION',
      `Unsupported registry settlement version: ${String(version)}.`,
    );
  }

  const pactId = assertValidPactId(pactIdRaw);
  const operationId = assertValidIdentitySegment(operationIdRaw, 'operationId');
  const kind = toRegistryKind(kindRaw);
  const amountStroops = assertValidAmountStroops(amountRaw);
  const asset = normalizeAsset(assetRaw);
  const network = typeof networkRaw === 'string' && networkRaw.length > 0 ? networkRaw : undefined;

  const eventIdentity = `registry:${REGISTRY_EVENT_SCHEMA_VERSION}:${pactId}:${operationId}:${kind}`;
  const payloadDigest = computePayloadDigest({
    source: 'registry',
    schemaVersion: REGISTRY_EVENT_SCHEMA_VERSION,
    pactId,
    operationId,
    kind,
    amountStroops,
    assetCode: asset?.code ?? null,
    assetIssuer: asset?.issuer ?? null,
    network: network ?? null,
  });

  return {
    eventIdentity,
    payloadDigest,
    source: 'registry',
    schemaVersion: REGISTRY_EVENT_SCHEMA_VERSION,
    pactId,
    operationId,
    kind,
    confirmed: true,
    ledgerSequence,
    ledgerHash: context.ledgerHash,
    txHash,
    amountStroops,
    asset,
    network,
  };
}

/**
 * Decodes an approved versioned provider escrow event (`escrow.v1`).
 * Rejects unconfirmed events, unsupported versions, missing fields, and
 * malformed identities or party addresses.
 */
export function decodeProviderEscrowEvent(
  raw: Record<string, unknown>,
  context: DecodePaymentEventContext,
): DecodedProviderPaymentEvent {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new PaymentEventDecodeError(
      'MALFORMED_EVENT_PAYLOAD',
      'Provider escrow event must be an object.',
    );
  }

  const ledgerSequence = assertValidLedgerSequence(
    raw.ledgerSequence ?? context.ledgerSequence,
  );

  const schemaVersion = raw.schemaVersion ?? raw.version;
  if (schemaVersion !== PROVIDER_EVENT_SCHEMA_VERSION) {
    throw new PaymentEventDecodeError(
      'UNSUPPORTED_EVENT_VERSION',
      `Unsupported provider event version: ${String(schemaVersion ?? 'missing')}.`,
    );
  }

  if (raw.confirmed !== true || context.confirmed === false) {
    throw new PaymentEventDecodeError(
      'UNCONFIRMED_EVENT',
      'Provider escrow event must be explicitly confirmed.',
    );
  }

  const providerId = assertValidIdentitySegment(raw.providerId, 'providerId');
  const providerEventId = assertValidIdentitySegment(
    raw.eventId ?? raw.providerEventId,
    'eventId',
  );
  const pactId = assertValidPactId(raw.pactId);
  const operationId = assertValidIdentitySegment(raw.operationId, 'operationId');
  const kind = toProviderKind(raw.kind ?? raw.status);
  const amountStroops = assertValidAmountStroops(raw.amountStroops ?? raw.amount);
  const asset = normalizeAsset(
    raw.asset ??
      (raw.assetCode !== undefined
        ? { code: raw.assetCode, issuer: raw.assetIssuer ?? null }
        : undefined),
  );

  const escrowAddress =
    raw.escrowAddress === undefined || raw.escrowAddress === null
      ? undefined
      : typeof raw.escrowAddress === 'string' && CONTRACT_ADDRESS_PATTERN.test(raw.escrowAddress)
        ? raw.escrowAddress
        : (() => {
            throw new PaymentEventDecodeError(
              'MALFORMED_EVENT_PAYLOAD',
              'escrowAddress must be a valid Soroban contract address.',
            );
          })();

  const buyer =
    raw.buyer === undefined || raw.buyer === null
      ? undefined
      : typeof raw.buyer === 'string' && STELLAR_PARTY_PATTERN.test(raw.buyer)
        ? raw.buyer
        : (() => {
            throw new PaymentEventDecodeError(
              'MALFORMED_EVENT_PAYLOAD',
              'buyer must be a valid Stellar address.',
            );
          })();

  const seller =
    raw.seller === undefined || raw.seller === null
      ? undefined
      : typeof raw.seller === 'string' && STELLAR_PARTY_PATTERN.test(raw.seller)
        ? raw.seller
        : (() => {
            throw new PaymentEventDecodeError(
              'MALFORMED_EVENT_PAYLOAD',
              'seller must be a valid Stellar address.',
            );
          })();

  const txHash =
    typeof raw.txHash === 'string' && raw.txHash.trim().length > 0
      ? raw.txHash.trim()
      : context.txHash;

  const network =
    typeof raw.network === 'string' && raw.network.trim().length > 0
      ? raw.network.trim()
      : undefined;

  const eventIdentity = `provider:${providerId}:${PROVIDER_EVENT_SCHEMA_VERSION}:${pactId}:${operationId}:${providerEventId}`;
  const payloadDigest = computePayloadDigest({
    source: 'provider',
    schemaVersion: PROVIDER_EVENT_SCHEMA_VERSION,
    providerId,
    providerEventId,
    pactId,
    operationId,
    kind,
    amountStroops,
    assetCode: asset?.code ?? null,
    assetIssuer: asset?.issuer ?? null,
    escrowAddress: escrowAddress ?? null,
    buyer: buyer ?? null,
    seller: seller ?? null,
    network: network ?? null,
  });

  return {
    eventIdentity,
    payloadDigest,
    source: 'provider',
    schemaVersion: PROVIDER_EVENT_SCHEMA_VERSION,
    providerId,
    providerEventId,
    pactId,
    operationId,
    kind,
    confirmed: true,
    ledgerSequence,
    ledgerHash: context.ledgerHash,
    txHash,
    amountStroops,
    asset,
    network,
    escrowAddress,
    buyer,
    seller,
  };
}

/**
 * Decodes either an approved registry `stlmtv1` event or a provider `escrow.v1`
 * event from a `LedgerEvent`. Fails closed on unknown or malformed events.
 */
export async function decodeCanonicalPaymentEvent(
  event: LedgerEvent,
  context: DecodePaymentEventContext,
): Promise<CanonicalPaymentEvent> {
  if (!event || typeof event !== 'object') {
    throw new PaymentEventDecodeError(
      'MALFORMED_EVENT_PAYLOAD',
      'Ledger event must be an object.',
    );
  }

  const payload =
    event.payload && typeof event.payload === 'object' && !Array.isArray(event.payload)
      ? (event.payload as Record<string, unknown>)
      : null;

  if (!payload) {
    throw new PaymentEventDecodeError(
      'MALFORMED_EVENT_PAYLOAD',
      'Ledger event payload must be an object.',
    );
  }

  if (event.type === 'escrow_provider' || payload.source === 'provider' || payload.providerId !== undefined) {
    return decodeProviderEscrowEvent(payload, context);
  }

  if (
    event.type === 'contract' ||
    event.type === 'registry_settlement' ||
    payload.source === 'registry' ||
    Array.isArray(payload.topic)
  ) {
    return decodeRegistrySettlementEvent(event, context);
  }

  throw new PaymentEventDecodeError(
    'UNSUPPORTED_EVENT_VERSION',
    `Unsupported payment event type: ${String(event.type)}.`,
  );
}

/**
 * Identifies whether a `LedgerEvent` is a payment/settlement event that should
 * be routed through the payment projector (as opposed to legacy commitment/attestor
 * events on the same ledger).
 */
export async function isPaymentProjectionCandidate(event: LedgerEvent): Promise<boolean> {
  if (!event || typeof event !== 'object') return false;
  if (event.type === 'escrow_provider' || event.type === 'registry_settlement') {
    return true;
  }
  const payload =
    event.payload && typeof event.payload === 'object' && !Array.isArray(event.payload)
      ? (event.payload as Record<string, unknown>)
      : null;
  if (!payload) return false;
  if (payload.source === 'provider' || payload.source === 'registry') return true;
  if (Array.isArray(payload.topic) && typeof payload.topic[0] === 'string') {
    try {
      const sym = await decodeBase64ScVal(payload.topic[0]);
      return typeof sym === 'string' && sym.startsWith('stlmt');
    } catch {
      return false;
    }
  }
  return false;
}
