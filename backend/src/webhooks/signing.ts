/**
 * Webhook signing (Pactum #438 / PACT-086).
 *
 * Delivery is only trustworthy if the receiver can prove two things about a
 * request: that Pactum sent it, and that it is not a replay. Both live in one
 * header so a receiver needs no extra state:
 *
 *   Pactum-Signature: t=<unix-seconds>,v1=<hex hmac-sha256 of "t.body">
 *
 * The signature covers the timestamp, so a captured body cannot be re-timestamped
 * without invalidating the digest. Verification is constant-time, accepts several
 * `v1` entries during secret rotation, and rejects timestamps outside the
 * tolerance window in either direction.
 *
 * Secrets are never returned, logged, or embedded in an error message; only the
 * fact that verification failed and why (category) is reported.
 */

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const WEBHOOK_SIGNATURE_SCHEME = 'v1';
export const WEBHOOK_SIGNATURE_HEADER = 'Pactum-Signature';
export const WEBHOOK_EVENT_ID_HEADER = 'Pactum-Event-Id';
export const WEBHOOK_DELIVERY_ID_HEADER = 'Pactum-Delivery-Id';
export const WEBHOOK_EVENT_VERSION = 'pact-webhook.v1';

/** Default replay window: five minutes either side of the receiver's clock. */
export const DEFAULT_WEBHOOK_TOLERANCE_SECONDS = 300;

/** Minimum secret length. Shorter secrets are rejected at configuration time. */
export const MIN_WEBHOOK_SECRET_LENGTH = 32;

export class WebhookSigningError extends Error {
  constructor(
    public readonly code: 'INVALID_SECRET' | 'INVALID_SIGNATURE_HEADER' | 'INVALID_TIMESTAMP',
    message: string,
  ) {
    super(message);
    this.name = 'WebhookSigningError';
  }
}

/** Rejects placeholder or short secrets before they ever sign a payload. */
export function assertWebhookSecret(secret: string): string {
  if (typeof secret !== 'string' || secret.length < MIN_WEBHOOK_SECRET_LENGTH) {
    throw new WebhookSigningError(
      'INVALID_SECRET',
      `webhook secret must be at least ${MIN_WEBHOOK_SECRET_LENGTH} characters`,
    );
  }
  if (/^(?:changeme|secret|test|example|password)/i.test(secret)) {
    throw new WebhookSigningError('INVALID_SECRET', 'webhook secret looks like a placeholder');
  }
  return secret;
}

/** Hex HMAC-SHA256 over `"<timestamp>.<body>"`. */
export function computeWebhookSignature(
  secret: string,
  timestampSeconds: number,
  body: string,
): string {
  const key = assertWebhookSecret(secret);
  if (!Number.isSafeInteger(timestampSeconds) || timestampSeconds < 0) {
    throw new WebhookSigningError('INVALID_TIMESTAMP', 'timestamp must be unix seconds');
  }
  return createHmac('sha256', key).update(`${timestampSeconds}.${body}`).digest('hex');
}

/** Build the `Pactum-Signature` header value for one delivery attempt. */
export function buildSignatureHeader(input: {
  secret: string;
  timestampSeconds: number;
  body: string;
  /** Extra signatures to emit alongside the primary one (secret rotation). */
  previousSecrets?: readonly string[];
}): string {
  const entries = [input.secret, ...(input.previousSecrets ?? [])]
    .filter((candidate): candidate is string => typeof candidate === 'string' && candidate.length > 0)
    .map((secret) => `${WEBHOOK_SIGNATURE_SCHEME}=${computeWebhookSignature(secret, input.timestampSeconds, input.body)}`);
  if (entries.length === 0) {
    throw new WebhookSigningError('INVALID_SECRET', 'at least one webhook secret is required');
  }
  return `t=${input.timestampSeconds},${entries.join(',')}`;
}

export interface ParsedWebhookSignature {
  timestampSeconds: number;
  signatures: string[];
}

export function parseSignatureHeader(header: string): ParsedWebhookSignature {
  if (typeof header !== 'string' || header.length === 0) {
    throw new WebhookSigningError('INVALID_SIGNATURE_HEADER', 'missing signature header');
  }
  let timestamp: number | null = null;
  const signatures: string[] = [];
  for (const part of header.split(',')) {
    const trimmed = part.trim();
    if (trimmed.length === 0) continue;
    const separator = trimmed.indexOf('=');
    if (separator <= 0) {
      throw new WebhookSigningError('INVALID_SIGNATURE_HEADER', 'malformed signature header');
    }
    const key = trimmed.slice(0, separator);
    const value = trimmed.slice(separator + 1);
    if (key === 't') {
      if (!/^\d{1,12}$/.test(value)) {
        throw new WebhookSigningError('INVALID_TIMESTAMP', 'signature timestamp is not unix seconds');
      }
      timestamp = Number(value);
      continue;
    }
    if (key === WEBHOOK_SIGNATURE_SCHEME) {
      if (!/^[a-f0-9]{64}$/i.test(value)) {
        throw new WebhookSigningError('INVALID_SIGNATURE_HEADER', 'signature digest is malformed');
      }
      signatures.push(value.toLowerCase());
      continue;
    }
    // Unknown schemes are ignored so a receiver can be upgraded to v2 without
    // breaking v1 verification.
  }
  if (timestamp === null) {
    throw new WebhookSigningError('INVALID_TIMESTAMP', 'signature header has no timestamp');
  }
  if (signatures.length === 0) {
    throw new WebhookSigningError('INVALID_SIGNATURE_HEADER', 'signature header has no v1 digest');
  }
  return { timestampSeconds: timestamp, signatures };
}

export type WebhookVerificationFailure =
  | 'MISSING_HEADER'
  | 'MALFORMED_HEADER'
  | 'STALE_TIMESTAMP'
  | 'SIGNATURE_MISMATCH';

export interface WebhookVerificationResult {
  valid: boolean;
  timestampSeconds: number | null;
  failure: WebhookVerificationFailure | null;
}

/**
 * Verify a delivery against one or more candidate secrets. Returns a result
 * object instead of throwing so receivers can answer 401 with a stable body.
 */
export function verifyWebhookSignature(input: {
  header: string | null | undefined;
  body: string;
  secrets: readonly string[];
  nowSeconds?: number;
  toleranceSeconds?: number;
}): WebhookVerificationResult {
  const nowSeconds = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  const tolerance = input.toleranceSeconds ?? DEFAULT_WEBHOOK_TOLERANCE_SECONDS;

  if (!input.header) {
    return { valid: false, timestampSeconds: null, failure: 'MISSING_HEADER' };
  }

  let parsed: ParsedWebhookSignature;
  try {
    parsed = parseSignatureHeader(input.header);
  } catch (error) {
    const failure: WebhookVerificationFailure =
      error instanceof WebhookSigningError && error.code === 'INVALID_TIMESTAMP'
        ? 'STALE_TIMESTAMP'
        : 'MALFORMED_HEADER';
    return { valid: false, timestampSeconds: null, failure };
  }

  if (Math.abs(nowSeconds - parsed.timestampSeconds) > tolerance) {
    return { valid: false, timestampSeconds: parsed.timestampSeconds, failure: 'STALE_TIMESTAMP' };
  }

  for (const secret of input.secrets) {
    if (typeof secret !== 'string' || secret.length < MIN_WEBHOOK_SECRET_LENGTH) continue;
    const expected = Buffer.from(
      createHmac('sha256', secret).update(`${parsed.timestampSeconds}.${input.body}`).digest('hex'),
      'hex',
    );
    for (const candidate of parsed.signatures) {
      const given = Buffer.from(candidate, 'hex');
      if (given.length === expected.length && timingSafeEqual(given, expected)) {
        return { valid: true, timestampSeconds: parsed.timestampSeconds, failure: null };
      }
    }
  }

  return { valid: false, timestampSeconds: parsed.timestampSeconds, failure: 'SIGNATURE_MISMATCH' };
}

/** New subscription secrets: high entropy, prefixed so they are recognisable in logs. */
export function generateWebhookSecret(): string {
  return `whsec_${randomBytes(32).toString('base64url')}`;
}

/**
 * Strip a destination URL down to something safe for a log or a delivery
 * history row: credentials, query string and fragment are removed, because
 * providers routinely put a token in the query.
 */
export function redactWebhookUrl(rawUrl: string): string {
  try {
    const url = new URL(rawUrl);
    url.username = '';
    url.password = '';
    url.search = '';
    url.hash = '';
    return url.toString();
  } catch {
    return '[invalid-url]';
  }
}
