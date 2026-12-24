import { publicEnv } from '../../lib/publicEnv';
import type { RoleEligibility, RoleEligibilityChecker, SessionRole } from './sessionRecovery';

/**
 * Interface assumption (PACT-064 / PACT-098):
 *   GET /api/v1/pacts/:pactId/access
 *   Headers: X-Actor-Address, Authorization: Bearer <session token>
 *   Response: { allowed: boolean, role: 'buyer' | 'seller' | 'resolver' | null, reason?: string }
 *
 * The server must verify the token signature and re-evaluate role membership
 * from canonical pact state on every call. The client never trusts cached roles
 * or a cached role from the session token. Until this endpoint is deployed, the
 * fixture checker in `sessionRecoveryFixtures.ts` provides deterministic paths.
 */

export type SessionRoleApiErrorCode =
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'INVALID_RESPONSE'
  | 'SERVER'
  | 'NETWORK';

export class SessionRoleApiError extends Error {
  readonly code: SessionRoleApiErrorCode;
  readonly status: number | null;

  constructor(code: SessionRoleApiErrorCode, message: string, status: number | null = null) {
    super(message);
    this.name = 'SessionRoleApiError';
    this.code = code;
    this.status = status;
  }
}

export interface HttpRoleEligibilityCheckerOptions {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

function defaultBaseUrl(): string {
  const env = publicEnv as Record<string, string | undefined> | undefined;
  return env?.NEXT_PUBLIC_API_URL ?? 'http://localhost:3000';
}

const ROLES: readonly SessionRole[] = ['buyer', 'seller', 'resolver'];
const REASON_PATTERN = /^[a-z0-9_.:-]{1,64}$/;

export function createHttpRoleEligibilityChecker(
  options: HttpRoleEligibilityCheckerOptions = {},
): RoleEligibilityChecker {
  const baseUrl = (options.baseUrl ?? defaultBaseUrl()).replace(/\/$/, '');
  const fetchImpl = options.fetchImpl ?? fetch;

  return async ({ account, token, pactId }): Promise<RoleEligibility> => {
    let response: Response;
    try {
      response = await fetchImpl(
        `${baseUrl}/api/v1/pacts/${encodeURIComponent(pactId)}/access`,
        {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            'X-Actor-Address': account,
            Authorization: `Bearer ${token}`,
          },
        },
      );
    } catch {
      throw new SessionRoleApiError(
        'NETWORK',
        'Could not check role eligibility. No protected action was run.',
      );
    }

    if (response.status === 401) {
      throw new SessionRoleApiError(
        'UNAUTHORIZED',
        'Your session is not accepted by the server. Sign in again.',
        401,
      );
    }
    if (response.status === 403) {
      return { allowed: false, role: null, reason: 'forbidden' };
    }
    if (response.status === 404) {
      return { allowed: false, role: null, reason: 'not_found' };
    }
    if (response.status >= 500) {
      throw new SessionRoleApiError(
        'SERVER',
        'The server could not check role eligibility. No protected action was run.',
        response.status,
      );
    }
    if (!response.ok) {
      throw new SessionRoleApiError(
        'INVALID_RESPONSE',
        'Role eligibility returned an unexpected response. No protected action was run.',
        response.status,
      );
    }

    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new SessionRoleApiError(
        'INVALID_RESPONSE',
        'Role eligibility returned unreadable data. No protected action was run.',
      );
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new SessionRoleApiError(
        'INVALID_RESPONSE',
        'Role eligibility returned an invalid payload. No protected action was run.',
      );
    }
    const record = body as Record<string, unknown>;
    const allowed = record.allowed;
    const role = record.role;
    if (typeof allowed !== 'boolean') {
      throw new SessionRoleApiError(
        'INVALID_RESPONSE',
        'Role eligibility response is missing `allowed`. No protected action was run.',
      );
    }
    if (role !== null && !ROLES.includes(role as SessionRole)) {
      throw new SessionRoleApiError(
        'INVALID_RESPONSE',
        'Role eligibility response contains an unknown role. No protected action was run.',
      );
    }
    if (allowed && role === null) {
      throw new SessionRoleApiError(
        'INVALID_RESPONSE',
        'Role eligibility response allowed access without a role. No protected action was run.',
      );
    }

    const reason =
      typeof record.reason === 'string' && REASON_PATTERN.test(record.reason)
        ? record.reason
        : undefined;
    return {
      allowed,
      role: allowed ? (role as SessionRole) : null,
      ...(reason ? { reason } : {}),
    };
  };
}
