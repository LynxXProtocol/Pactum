/**
 * XDR encoding and decoding utilities for the Pactum contract types.
 *
 * All Soroban contract values are encoded as ScVal (XDR). This module
 * provides thin, type-safe wrappers so callers never touch raw XDR.
 */
import { Address, nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk';
import { CommitmentStatus, type Commitment, type Reputation } from './types.js';

// ─── Encoding ────────────────────────────────────────────────────────────────

/** Encode a Stellar address string as a ScVal Address. */
export function encodeAddress(address: string): xdr.ScVal {
  return new Address(address).toScVal();
}

/** Encode a u64 bigint as a ScVal u64. */
export function encodeU64(value: bigint): xdr.ScVal {
  if (value < 0n || value > 0xffff_ffff_ffff_ffffn) {
    throw new RangeError('encodeU64: value must be between 0 and 2^64 - 1.');
  }
  return nativeToScVal(value, { type: 'u64' });
}

/** Encode a u32 number as a ScVal u32. */
export function encodeU32(value: number): xdr.ScVal {
  if (!Number.isInteger(value) || value < 0 || value > 0xffff_ffff) {
    throw new RangeError('encodeU32: value must be an integer between 0 and 2^32 - 1.');
  }
  return nativeToScVal(value, { type: 'u32' });
}

/**
 * Encode a CommitmentStatus contract enum as its Soroban symbolic unit variant.
 */
export function encodeCommitmentStatus(status: CommitmentStatus): xdr.ScVal {
  const variantName = CommitmentStatus[status];
  if (typeof variantName !== 'string') {
    throw new RangeError(`encodeCommitmentStatus: unknown status value ${status}.`);
  }
  return xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(variantName)]);
}

/** Encode a signed i128 integer as a ScVal i128. */
export function encodeI128(value: bigint): xdr.ScVal {
  const min = -(1n << 127n);
  const max = (1n << 127n) - 1n;
  if (value < min || value > max) {
    throw new RangeError('encodeI128: value is outside the signed 128-bit range.');
  }
  return nativeToScVal(value, { type: 'i128' });
}

/** Encode a Soroban symbol argument. */
export function encodeSymbol(value: string): xdr.ScVal {
  if (
    value.length < 1 ||
    value.length > 32 ||
    Array.from(value).some((char) => char.charCodeAt(0) > 127)
  ) {
    throw new Error('encodeSymbol: expected a 1-32 character ASCII symbol.');
  }
  return xdr.ScVal.scvSymbol(value);
}

/** Encode the V2 provider identity as a Soroban contract struct. */
export function encodeProviderIdentity(identity: {
  provider: string;
  version: number;
  code_hash: string;
}): xdr.ScVal {
  return xdr.ScVal.scvMap([
    new xdr.ScMapEntry({ key: encodeSymbol('code_hash'), val: encodeBytes32(identity.code_hash) }),
    new xdr.ScMapEntry({ key: encodeSymbol('provider'), val: encodeAddress(identity.provider) }),
    new xdr.ScMapEntry({ key: encodeSymbol('version'), val: encodeU32(identity.version) }),
  ]);
}

/** Encode a boolean argument. */
export function encodeBool(value: boolean): xdr.ScVal {
  return xdr.ScVal.scvBool(value);
}

/**
 * Encode a 32-byte hex string as a ScVal Bytes (BytesN<32>).
 */
export function encodeBytes32(hex: string): xdr.ScVal {
  const normalized = hex.startsWith('0x') ? hex.slice(2) : hex;
  if (!/^[0-9a-fA-F]{64}$/.test(normalized)) {
    throw new Error('encodeBytes32: expected a 32-byte hexadecimal string (64 hex characters).');
  }
  const buf = Buffer.from(normalized, 'hex');
  return xdr.ScVal.scvBytes(buf);
}

/**
 * Encode an array of address strings as a ScVal Vec<Address>.
 */
export function encodeAddressVec(addresses: string[]): xdr.ScVal {
  return xdr.ScVal.scvVec(addresses.map(encodeAddress));
}

/**
 * Encode an optional address string as a ScVal Option<Address> -- `scvVoid()` for `undefined`
 * (Soroban's `None`), the address's own ScVal otherwise (`Some`).
 */
export function encodeOptionAddress(address: string | undefined): xdr.ScVal {
  return address === undefined ? xdr.ScVal.scvVoid() : encodeAddress(address);
}

/**
 * Encode an optional u32 as a ScVal Option<u32> -- `scvVoid()` for `undefined` (Soroban's
 * `None`), the value's own ScVal otherwise (`Some`).
 */
export function encodeOptionU32(value: number | undefined): xdr.ScVal {
  return value === undefined ? xdr.ScVal.scvVoid() : encodeU32(value);
}

// ─── Decoding ────────────────────────────────────────────────────────────────

/**
 * Decode a raw ScVal returned by Soroban simulation into a typed Commitment.
 *
 * The contract returns a `Commitment` struct serialised as a Soroban Map of
 * field-name symbols to values. `scValToNative` converts it to a plain object
 * with camelCase keys (actually the field names as written in Rust, so
 * snake_case). We normalise to the SDK's camelCase convention.
 */
export function decodeCommitment(val: xdr.ScVal): Commitment {
  // scValToNative converts Soroban Maps to plain JS objects with string keys.
  // For #[contracttype] structs the keys are the Rust field names (snake_case).
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const raw: any = scValToNative(val);

  const counters = raw.counters == null ? undefined : BigInt(raw.counters);
  const counterLane = (packed: bigint, lane: number): number =>
    Number((packed >> (BigInt(lane) * 16n)) & 0xffffn);

  return {
    id: BigInt(raw.id),
    issuer: raw.issuer.toString(),
    counterparty: raw.counterparty.toString(),
    termsHash: bufferToHex(raw.terms_hash),
    dueAt: BigInt(raw.due_at),
    status: decodeCommitmentStatus(raw.status),
    createdAt: BigInt(raw.created_at),
    attestedAt: raw.attested_at != null ? BigInt(raw.attested_at) : null,
    resolverAddress: raw.resolver_address?.toString(),
    oracle: raw.oracle != null ? raw.oracle.toString() : null,
    schemaId: raw.schema_id != null ? Number(raw.schema_id) : null,
    attestors: Array.isArray(raw.attestors) ? raw.attestors.map((a: unknown) => String(a)) : [],
    counters,
    milestoneCount: counters === undefined ? undefined : counterLane(counters, 0),
    milestonesAttested: counters === undefined ? undefined : counterLane(counters, 1),
    lateMilestones: counters === undefined ? undefined : counterLane(counters, 2),
    threshold:
      raw.threshold == null
        ? counters === undefined
          ? 0
          : counterLane(counters, 3)
        : Number(raw.threshold),
  };
}

/**
 * Decode a raw ScVal returned by Soroban simulation into a typed Reputation.
 */
export function decodeReputation(val: xdr.ScVal): Reputation {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const raw: any = scValToNative(val);
  return {
    fulfilledCount: Number(raw.fulfilled_count),
    lateCount: Number(raw.late_count),
    breachedCount: Number(raw.breached_count),
  };
}

/**
 * Decode a raw ScVal into a CommitmentStatus enum value.
 * Soroban unit-variant ScVals become one-element arrays or variant maps through
 * `scValToNative`. We map the symbolic variant back to the public numeric enum.
 */
export function decodeCommitmentStatus(raw: unknown): CommitmentStatus {
  if (Array.isArray(raw) && raw.length === 1 && typeof raw[0] === 'string') {
    const idx = (CommitmentStatus as Record<string, unknown>)[raw[0]];
    if (typeof idx === 'number') return idx;
  }
  if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
    const keys = Object.keys(raw);
    if (keys.length === 1) {
      const key = keys[0];
      const idx = (CommitmentStatus as Record<string, unknown>)[key];
      if (typeof idx === 'number') return idx;
    }
  }
  if (typeof raw === 'number' && Number.isInteger(raw) && CommitmentStatus[raw] !== undefined) {
    return raw as CommitmentStatus;
  }
  if (typeof raw === 'bigint') {
    const asNumber = Number(raw);
    if (Number.isSafeInteger(asNumber) && CommitmentStatus[asNumber] !== undefined) {
      return asNumber as CommitmentStatus;
    }
  }
  if (typeof raw === 'string') {
    const idx = (CommitmentStatus as Record<string, unknown>)[raw];
    if (typeof idx === 'number') return idx;
  }
  throw new Error(`decodeCommitmentStatus: unrecognized contract enum value ${String(raw)}.`);
}

// ─── Internal helpers ─────────────────────────────────────────────────────────

function bufferToHex(buf: unknown): string {
  if (buf instanceof Uint8Array || Buffer.isBuffer(buf as object)) {
    return Buffer.from(buf as Uint8Array).toString('hex');
  }
  // Already a hex string
  if (typeof buf === 'string') return buf;
  return String(buf);
}
