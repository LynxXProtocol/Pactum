/**
 * Canonical encoding and hashing helpers.
 *
 * A delivery digest is the only thing the buyer's approval binds to, so it has
 * to be reproducible by anyone re-verifying the artifact: sha256 over the exact
 * bytes the seller uploaded, hex encoded, lowercase. Strings are treated as
 * UTF-8; callers that already have bytes (a file, a base64 payload they decoded)
 * pass a `Uint8Array` so no transcoding happens on the way in.
 */
import { createHash } from 'node:crypto';

export const SHA256_HEX_LENGTH = 64;

const HEX_32_BYTES = /^[0-9a-f]{64}$/u;

/** Coerces the accepted content inputs into bytes without extra normalization. */
export function toBytes(input: Uint8Array | string): Uint8Array {
  if (typeof input === 'string') {
    return new TextEncoder().encode(input);
  }
  if (input instanceof Uint8Array) {
    // Copy so a caller mutating its buffer afterwards cannot change a recorded digest.
    return new Uint8Array(input);
  }
  throw new TypeError('Expected a string or Uint8Array payload.');
}

/** sha256 of the given bytes, lowercase hex. */
export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** Convenience wrapper: sha256 of a string payload (UTF-8) or byte payload. */
export function digestPayload(input: Uint8Array | string): string {
  return sha256Hex(toBytes(input));
}

/** True when the value is a lowercase hex-encoded 32-byte digest. */
export function isHexDigest(value: unknown): value is string {
  return typeof value === 'string' && HEX_32_BYTES.test(value);
}

/**
 * Deterministic JSON encoding: object keys sorted at every depth, `bigint`
 * rendered as a decimal string, no whitespace. Used for idempotency and
 * escalation identity keys so the same logical request always hashes the same
 * way regardless of property insertion order.
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(normalize(value));
}

function normalize(value: unknown): unknown {
  if (typeof value === 'bigint') {
    return value.toString(10);
  }
  if (Array.isArray(value)) {
    return value.map((entry) => normalize(entry));
  }
  if (value !== null && typeof value === 'object') {
    const source = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) {
      const entry = source[key];
      if (entry === undefined) {
        continue;
      }
      out[key] = normalize(entry);
    }
    return out;
  }
  return value;
}

/** Digest of a canonical JSON document, lowercase hex. */
export function digestCanonical(value: unknown): string {
  return sha256Hex(new TextEncoder().encode(canonicalJson(value)));
}
