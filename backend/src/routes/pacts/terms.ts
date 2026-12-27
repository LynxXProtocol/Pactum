import crypto from 'node:crypto';
import { z } from 'zod';
import { PactConflictError, PactTerms, PactValidationError } from './types';

/**
 * Immutable pact-terms hashing (PACT-078 / issue #429).
 *
 * A terms digest is the document both parties agree to. It must be reproducible
 * outside this process, so the encoding is intentionally explicit:
 *
 *   sha256(JSON.stringify({ domain, version, terms: canonicalTerms }))
 *
 * - `domain` separates pact terms from delivery digests, wallet intents, policy
 *   snapshots and any other hash that may be stored beside them.
 * - `version` lets the supported terms schema evolve without silently changing
 *   the meaning of an existing digest. A consumer that sees an unknown version
 *   must fail closed instead of guessing.
 * - `terms` contains only the supported schema fields. Object keys are sorted,
 *   metadata keys are sorted, and `dueAt` is normalised to a UTC ISO instant.
 *
 * Compatibility: hashes written by the previous implementation (sha256 over a
 * sorted JSON object with no domain/version envelope) are still verifiable
 * through `computeLegacyTermsHash` / `verifyTermsHash`. New writes always use
 * the versioned encoding.
 */

export const PACT_TERMS_HASH_DOMAIN = 'pactum.payment-pact.terms' as const;
export const PACT_TERMS_HASH_VERSION = 'pact-terms.v1' as const;
export const PACT_TERMS_HASH_LEGACY_VERSION = 'pact-terms.legacy' as const;
export const PACT_TERMS_HASH_ALGORITHM = 'sha256' as const;

/** Supported schema version, exposed separately from the hash encoding version. */
export const PACT_TERMS_SCHEMA_VERSION = PACT_TERMS_HASH_VERSION;

const HASH_HEX_RE = /^[0-9a-f]{64}$/u;

export const pactTermsSchema = z
  .object({
    title: z.string().min(1).max(200),
    description: z.string().min(1).max(4000),
    amountMinor: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    currency: z.string().min(1).max(16),
    dueAt: z.string().datetime(),
    metadata: z
      .record(z.string(), z.union([z.string(), z.number().finite(), z.boolean()]))
      .optional(),
  })
  .strict();

/** Alias used by callers that prefer a schema-oriented name. */
export const supportedPactTermsSchema = pactTermsSchema;

export interface TermsHashContext {
  readonly domain?: string;
  readonly version?: string;
}

export interface TermsHashVerificationOptions {
  /** Hash encoding version persisted with the record, when known. */
  readonly version?: string | null;
  /** Verify pre-envelope hashes for records written before PACT-078. */
  readonly allowLegacy?: boolean;
  readonly context?: TermsHashContext;
}

export interface CanonicalTermsHashPayload {
  readonly domain: string;
  readonly version: string;
  readonly terms: PactTerms;
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const entry = (value as Record<string, unknown>)[key];
      if (entry !== undefined) {
        out[key] = canonicalize(entry);
      }
    }
    return out;
  }
  return value;
}

function normalizeMetadata(
  metadata: PactTerms['metadata'],
): Record<string, string | number | boolean> | undefined {
  if (metadata === undefined) return undefined;
  const out: Record<string, string | number | boolean> = {};
  for (const key of Object.keys(metadata).sort()) {
    const value = metadata[key];
    if (value === undefined) continue;
    if (typeof value === 'number' && !Number.isFinite(value)) {
      throw new PactValidationError(
        'INVALID_TERMS',
        'Pact terms metadata numbers must be finite',
      );
    }
    out[key] = value;
  }
  return out;
}

/**
 * Validates and canonicalises an untrusted terms document.
 *
 * Unknown fields are rejected rather than silently included or dropped: a
 * signer must never believe they agreed to a field the hash did not cover.
 */
export function canonicalizePactTerms(input: unknown): PactTerms {
  const parsed = pactTermsSchema.safeParse(input);
  if (!parsed.success) {
    throw new PactValidationError(
      'INVALID_TERMS',
      'Pact terms do not match the supported terms schema',
    );
  }

  const dueAtMs = Date.parse(parsed.data.dueAt);
  if (!Number.isFinite(dueAtMs)) {
    throw new PactValidationError('INVALID_TERMS', 'Pact terms dueAt is not a valid instant');
  }

  const metadata = normalizeMetadata(parsed.data.metadata);
  const canonical: PactTerms = {
    title: parsed.data.title,
    description: parsed.data.description,
    amountMinor: parsed.data.amountMinor,
    currency: parsed.data.currency,
    dueAt: new Date(dueAtMs).toISOString(),
  };
  if (metadata !== undefined) {
    canonical.metadata = metadata;
  }
  return canonical;
}

/**
 * Canonical form used inside the hash envelope. Optional metadata is represented
 * as an empty object so `{ metadata: {} }` and an omitted metadata field describe
 * the same agreement.
 */
export function canonicalTermsForHash(terms: PactTerms): PactTerms {
  const canonical = canonicalizePactTerms(terms);
  return {
    title: canonical.title,
    description: canonical.description,
    amountMinor: canonical.amountMinor,
    currency: canonical.currency,
    dueAt: canonical.dueAt,
    metadata: canonical.metadata ?? {},
  };
}

function resolveHashContext(context?: TermsHashContext): {
  domain: string;
  version: string;
} {
  const domain = context?.domain ?? PACT_TERMS_HASH_DOMAIN;
  const version = context?.version ?? PACT_TERMS_HASH_VERSION;
  if (typeof domain !== 'string' || domain.trim().length === 0) {
    throw new PactValidationError(
      'INVALID_TERMS_HASH_CONTEXT',
      'Terms hash domain must be a non-empty string',
    );
  }
  if (typeof version !== 'string' || version.trim().length === 0) {
    throw new PactValidationError(
      'INVALID_TERMS_HASH_CONTEXT',
      'Terms hash version must be a non-empty string',
    );
  }
  return { domain, version };
}

export function termsHashPayload(
  terms: PactTerms,
  context?: TermsHashContext,
): CanonicalTermsHashPayload {
  const resolved = resolveHashContext(context);
  return {
    domain: resolved.domain,
    version: resolved.version,
    terms: canonicalTermsForHash(terms),
  };
}

/** Canonical JSON input to the terms digest, useful for reproducible fixtures. */
export function canonicalTermsHashInput(
  terms: PactTerms,
  context?: TermsHashContext,
): string {
  return JSON.stringify(termsHashPayload(terms, context));
}

/** Domain/version-separated immutable digest of the supported terms schema. */
export function computeTermsHash(terms: PactTerms, context?: TermsHashContext): string {
  return crypto
    .createHash(PACT_TERMS_HASH_ALGORITHM)
    .update(canonicalTermsHashInput(terms, context), 'utf8')
    .digest('hex');
}

/**
 * Pre-PACT-078 digest, retained only to verify already-persisted records.
 * New records must never use this function.
 */
export function computeLegacyTermsHash(terms: unknown): string {
  return crypto
    .createHash(PACT_TERMS_HASH_ALGORITHM)
    .update(JSON.stringify(canonicalize(terms)), 'utf8')
    .digest('hex');
}

function safeEqualHex(expected: string, actual: string): boolean {
  if (!HASH_HEX_RE.test(expected) || !HASH_HEX_RE.test(actual)) return false;
  return crypto.timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(actual, 'hex'));
}

/**
 * Verifies a stored digest against the canonical terms.
 *
 * `version` pins the expected encoding. Unknown versions fail closed. When no
 * version is recorded (legacy rows), the versioned digest is preferred and the
 * pre-envelope digest is accepted only when `allowLegacy` is true.
 */
export function verifyTermsHash(
  terms: unknown,
  expectedHash: string,
  options: TermsHashVerificationOptions = {},
): boolean {
  if (typeof expectedHash !== 'string') return false;
  const expected = expectedHash.toLowerCase();
  const version = options.version ?? null;
  const allowLegacy =
    options.allowLegacy ?? (version === null || version === PACT_TERMS_HASH_LEGACY_VERSION);

  if (version !== null && version !== PACT_TERMS_HASH_VERSION) {
    if (version !== PACT_TERMS_HASH_LEGACY_VERSION) return false;
    if (!allowLegacy) return false;
    try {
      return safeEqualHex(expected, computeLegacyTermsHash(terms));
    } catch {
      return false;
    }
  }

  try {
    const canonical = canonicalizePactTerms(terms);
    if (safeEqualHex(expected, computeTermsHash(canonical, options.context))) {
      return true;
    }
  } catch {
    // Fall through to legacy verification only when explicitly permitted.
  }

  if (!allowLegacy) return false;
  try {
    return safeEqualHex(expected, computeLegacyTermsHash(terms));
  } catch {
    return false;
  }
}

/** Throws a non-sensitive conflict when a persisted document was altered. */
export function assertTermsHash(
  terms: unknown,
  expectedHash: string,
  options: TermsHashVerificationOptions = {},
): void {
  if (!verifyTermsHash(terms, expectedHash, options)) {
    throw new PactConflictError(
      'TERMS_HASH_MISMATCH',
      'Pact terms do not match the recorded immutable hash',
    );
  }
}

/** True when a stored value is a lowercase or uppercase 32-byte hex digest. */
export function isTermsHash(value: unknown): value is string {
  return typeof value === 'string' && HASH_HEX_RE.test(value.toLowerCase());
}
