import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Authenticated status subscriptions (PACT-085 / issue #436).
 *
 * The token is a compact HS256 JWT minted by the Pactum backend (or an
 * authorized gateway) for a connected Stellar account. Claims:
 *   sub   — Stellar public key (G..., 56 chars)
 *   pacts — pact / commitment ids the account may subscribe to
 *   exp   — expiry in unix seconds
 *   iat   — optional issued-at in unix seconds
 *   jti   — optional stable client/session id used to dedupe reconnects
 *
 * The secret comes from PACTUM_WS_TOKEN_SECRET and must be at least 32
 * characters. If it is missing, verification fails closed (never accepts).
 */
export const SUBSCRIPTION_TOKEN_ENV = 'PACTUM_WS_TOKEN_SECRET';
const MIN_SECRET_LENGTH = 32;
const STELLAR_ADDRESS = /^G[A-Z2-7]{55}$/;
const PACT_ID = /^[A-Za-z0-9:_.-]{1,128}$/;
const MAX_PACT_SCOPE = 100;

export interface SubscriptionClaims {
  sub: string;
  pacts: string[];
  exp: number;
  iat?: number;
  jti?: string;
}

export type SubscriptionAuthFailureCode =
  | 'AUTH_NOT_CONFIGURED'
  | 'MISSING_TOKEN'
  | 'INVALID_TOKEN'
  | 'EXPIRED_TOKEN'
  | 'INVALID_ADDRESS'
  | 'INVALID_SCOPE';

export type SubscriptionAuthResult =
  | { ok: true; claims: SubscriptionClaims }
  | { ok: false; code: SubscriptionAuthFailureCode };

function base64UrlEncode(value: Buffer | string): string {
  return Buffer.from(value).toString('base64url');
}

function base64UrlDecode(value: string): Buffer | null {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return null;
  try {
    return Buffer.from(value, 'base64url');
  } catch {
    return null;
  }
}

function sign(input: string, secret: string): string {
  return createHmac('sha256', secret).update(input).digest('base64url');
}

function readSecret(secret?: string): string | null {
  const value = secret ?? process.env[SUBSCRIPTION_TOKEN_ENV];
  if (!value || value.length < MIN_SECRET_LENGTH) return null;
  return value;
}

/** Returns the configured secret or null. Never logs the secret. */
export function getSubscriptionSecretFromEnv(): string | null {
  return readSecret();
}

/** Mints an HS256 subscription token. Used by the token endpoint and tests. */
export function signSubscriptionToken(
  claims: SubscriptionClaims,
  secret?: string,
): string {
  const key = readSecret(secret);
  if (!key) {
    throw new Error(`${SUBSCRIPTION_TOKEN_ENV} is not configured`);
  }
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = base64UrlEncode(JSON.stringify(claims));
  const signature = sign(`${header}.${payload}`, key);
  return `${header}.${payload}.${signature}`;
}

function validateClaims(raw: unknown, nowSeconds: number): SubscriptionAuthResult {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, code: 'INVALID_TOKEN' };
  }
  const data = raw as Record<string, unknown>;
  if (typeof data.sub !== 'string' || !STELLAR_ADDRESS.test(data.sub)) {
    return { ok: false, code: 'INVALID_ADDRESS' };
  }
  if (
    !Array.isArray(data.pacts) ||
    data.pacts.length === 0 ||
    data.pacts.length > MAX_PACT_SCOPE ||
    !data.pacts.every((p) => typeof p === 'string' && PACT_ID.test(p))
  ) {
    return { ok: false, code: 'INVALID_SCOPE' };
  }
  if (typeof data.exp !== 'number' || !Number.isFinite(data.exp)) {
    return { ok: false, code: 'INVALID_TOKEN' };
  }
  if (data.exp <= nowSeconds) {
    return { ok: false, code: 'EXPIRED_TOKEN' };
  }
  if (data.iat !== undefined && (typeof data.iat !== 'number' || !Number.isFinite(data.iat))) {
    return { ok: false, code: 'INVALID_TOKEN' };
  }
  if (data.jti !== undefined && (typeof data.jti !== 'string' || data.jti.length > 128)) {
    return { ok: false, code: 'INVALID_TOKEN' };
  }
  return {
    ok: true,
    claims: {
      sub: data.sub,
      pacts: Array.from(new Set(data.pacts as string[])),
      exp: data.exp,
      iat: data.iat as number | undefined,
      jti: data.jti as string | undefined,
    },
  };
}

/**
 * Verifies token signature, algorithm, scope and expiry. Fails closed on any
 * malformed input. Never throws on attacker-controlled input.
 */
export function verifySubscriptionToken(
  token: string | null | undefined,
  secret?: string,
  nowMs: number = Date.now(),
): SubscriptionAuthResult {
  const key = readSecret(secret);
  if (!key) return { ok: false, code: 'AUTH_NOT_CONFIGURED' };
  if (typeof token !== 'string' || token.trim().length === 0) {
    return { ok: false, code: 'MISSING_TOKEN' };
  }
  const tokenValue = token.trim();
  if (tokenValue.length > 8192) return { ok: false, code: 'INVALID_TOKEN' };

  const parts = tokenValue.split('.');
  if (parts.length !== 3) return { ok: false, code: 'INVALID_TOKEN' };
  const [headerPart, payloadPart, signaturePart] = parts;

  const headerBuf = base64UrlDecode(headerPart);
  const payloadBuf = base64UrlDecode(payloadPart);
  const signatureBuf = base64UrlDecode(signaturePart);
  if (!headerBuf || !payloadBuf || !signatureBuf) {
    return { ok: false, code: 'INVALID_TOKEN' };
  }

  let header: unknown;
  let payload: unknown;
  try {
    header = JSON.parse(headerBuf.toString('utf8'));
    payload = JSON.parse(payloadBuf.toString('utf8'));
  } catch {
    return { ok: false, code: 'INVALID_TOKEN' };
  }
  if (
    !header ||
    typeof header !== 'object' ||
    (header as Record<string, unknown>).alg !== 'HS256'
  ) {
    return { ok: false, code: 'INVALID_TOKEN' };
  }

  const expected = Buffer.from(sign(`${headerPart}.${payloadPart}`, key), 'base64url');
  if (signatureBuf.length !== expected.length || !timingSafeEqual(signatureBuf, expected)) {
    return { ok: false, code: 'INVALID_TOKEN' };
  }

  return validateClaims(payload, Math.floor(nowMs / 1000));
}

/** Extracts a token from `?token=` on a WebSocket upgrade URL. */
export function extractTokenFromUrl(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url, 'http://localhost');
    const token = parsed.searchParams.get('token');
    return token && token.length > 0 ? token : null;
  } catch {
    return null;
  }
}
