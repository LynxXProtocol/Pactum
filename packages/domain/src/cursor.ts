/**
 * Versioned keyset cursor for pact list responses.
 *
 * The existing backend cursor is `base64url(JSON.stringify({ time, id }))`.
 * The v1 contract keeps that exact wire format readable while adding a
 * version discriminator on encode (`{ v: 1, time, id }`). Decoding accepts
 * both forms and returns `{ time, id }` with `id` normalized to a canonical
 * string, so legacy cursors already handed to clients keep working.
 */

import { ContractValidationError, type ValidationIssue } from './errors.js';
import { isPactId, normalizePactId } from './primitives.js';
import { PACT_CURSOR_VERSION } from './versions.js';

export interface PactCursor {
  readonly time: string;
  readonly id: string;
}

export type PactCursorDecodeResult =
  | { readonly ok: true; readonly cursor: PactCursor; readonly legacy: boolean }
  | { readonly ok: false; readonly error: CursorDecodeError; readonly message: string };

export type CursorDecodeError =
  'malformed_token' | 'unsupported_cursor_version' | 'invalid_cursor_time' | 'invalid_cursor_id';

function isValidIsoTime(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0) return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed);
}

// Buffer's browser polyfill does not implement the `base64url` encoding, so
// encode/decode through standard base64 and translate the URL-safe alphabet.
function toBase64Url(value: string): string {
  return Buffer.from(value, 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function fromBase64Url(token: string): string {
  const normalized = token.replace(/-/g, '+').replace(/_/g, '/');
  const padding = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
  return Buffer.from(normalized + padding, 'base64').toString('utf8');
}

/** Encodes a keyset cursor with a version discriminator. */
export function encodePactCursor(cursor: { time: string; id: string | number | bigint }): string {
  if (!isValidIsoTime(cursor.time)) {
    throw new ContractValidationError(
      'INVALID_CURSOR',
      'Cursor time must be an ISO-8601 timestamp.',
      [{ field: 'time', code: 'invalid_cursor_time', message: 'Cursor time is not parseable.' }],
    );
  }
  const id = normalizePactId(cursor.id);
  return toBase64Url(JSON.stringify({ v: PACT_CURSOR_VERSION, time: cursor.time, id }));
}

/**
 * Decodes either a versioned v1 cursor or a legacy `{ time, id }` cursor.
 * Never throws; returns a diagnosable error result for malformed input.
 */
export function decodePactCursor(token: string): PactCursorDecodeResult {
  if (typeof token !== 'string' || token.length === 0) {
    return { ok: false, error: 'malformed_token', message: 'Cursor token is empty.' };
  }

  let parsed: unknown;
  try {
    const raw = fromBase64Url(token);
    parsed = JSON.parse(raw);
  } catch {
    return {
      ok: false,
      error: 'malformed_token',
      message: 'Cursor token is not valid base64url JSON.',
    };
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return {
      ok: false,
      error: 'malformed_token',
      message: 'Cursor payload must be a JSON object.',
    };
  }

  const record = parsed as Record<string, unknown>;
  const version = record.v;
  if (version !== undefined && version !== PACT_CURSOR_VERSION) {
    return {
      ok: false,
      error: 'unsupported_cursor_version',
      message: `Unsupported cursor version: ${String(version)}.`,
    };
  }

  if (!isValidIsoTime(record.time)) {
    return {
      ok: false,
      error: 'invalid_cursor_time',
      message: 'Cursor time must be an ISO-8601 timestamp.',
    };
  }

  if (typeof record.id !== 'string' || !isPactId(record.id)) {
    return {
      ok: false,
      error: 'invalid_cursor_id',
      message: 'Cursor id must be a canonical string identifier.',
    };
  }

  return {
    ok: true,
    cursor: Object.freeze({ time: record.time, id: record.id }),
    legacy: version === undefined,
  };
}

export interface CursorPageV1 {
  readonly limit: number;
  readonly next_cursor: string | null;
  readonly has_more: boolean;
}

export function validateCursorPageV1(value: unknown): {
  valid: boolean;
  issues: readonly ValidationIssue[];
} {
  const issues: ValidationIssue[] = [];
  const push = (field: string, code: string, message: string) => {
    issues.push({ field, code, message });
  };

  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    push('page', 'not_object', 'Cursor page metadata must be an object.');
    return { valid: false, issues };
  }
  const page = value as Record<string, unknown>;
  if (typeof page.limit !== 'number' || !Number.isInteger(page.limit) || page.limit < 1) {
    push('limit', 'invalid_limit', 'limit must be a positive integer.');
  }
  if (typeof page.has_more !== 'boolean') {
    push('has_more', 'invalid_has_more', 'has_more must be a boolean.');
  }
  if (page.next_cursor !== null && typeof page.next_cursor !== 'string') {
    push('next_cursor', 'invalid_next_cursor', 'next_cursor must be a string or null.');
  } else if (typeof page.next_cursor === 'string') {
    const decoded = decodePactCursor(page.next_cursor);
    if (!decoded.ok) {
      push('next_cursor', decoded.error, decoded.message);
    }
  }
  if (page.has_more === true && page.next_cursor === null) {
    push('next_cursor', 'missing_next_cursor', 'has_more=true requires a next_cursor.');
  }
  if (page.has_more === false && page.next_cursor !== null) {
    push('next_cursor', 'unexpected_next_cursor', 'has_more=false must have next_cursor=null.');
  }

  return { valid: issues.length === 0, issues };
}
