import type {
  ReauthenticationResult,
  RoleEligibility,
  RoleEligibilityChecker,
  SafePactDraftInput,
  SessionRole,
} from './sessionRecovery';
import { SAFE_DRAFT_VERSION } from './sessionRecovery';

/** Deterministic public fixtures for tests and local walkthroughs. No secrets. */
export const FIXTURE_SESSION_ADDRESS = 'GBUSPACRAZBIXDMCLR6QH7JPWRFLYY3IS6ML3SGZGKUM3Y5HJ2WIUSTG';
export const FIXTURE_SESSION_OTHER_ADDRESS =
  'GCIJTYRKCNRIP3ZIBLIBWIUS4BF3KP6YNEAO72KQY7TKEFQHCEQG7RKQ';
export const FIXTURE_SESSION_LINKED_ADDRESS =
  'GADQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOZPI';
export const FIXTURE_SESSION_PACT_ID = 'pact-fixture-0001';
export const FIXTURE_SESSION_NOW_SECONDS = 1_797_350_400; // 2026-12-16T12:00:00Z

function base64UrlJson(value: unknown): string {
  const text = JSON.stringify(value);
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Unsigned fixture token for client-side claims/expiry tests only. It is never
 * a real session and must not be accepted by any server.
 */
export function createFixtureSessionToken(
  options: {
    primaryAddress?: string;
    linkedAddresses?: string[];
    issuedAt?: number;
    expiresAt?: number;
    sessionId?: string;
  } = {},
): string {
  const issuedAt = options.issuedAt ?? FIXTURE_SESSION_NOW_SECONDS - 60;
  const expiresAt = options.expiresAt ?? FIXTURE_SESSION_NOW_SECONDS + 3600;
  const header = base64UrlJson({ alg: 'HS256', typ: 'PACT-AUTH' });
  const payload = base64UrlJson({
    primaryAddress: options.primaryAddress ?? FIXTURE_SESSION_ADDRESS,
    linkedAddresses: options.linkedAddresses ?? [],
    sessionId: options.sessionId ?? 'session-fixture-0001',
    issuedAt,
    expiresAt,
  });
  return `${header}.${payload}.fixture-signature-not-for-server-use`;
}

export function createFixtureSafeDraft(
  overrides: Partial<SafePactDraftInput> = {},
): SafePactDraftInput {
  return {
    ownerAddress: FIXTURE_SESSION_ADDRESS,
    pactId: FIXTURE_SESSION_PACT_ID,
    role: 'buyer',
    step: 'review',
    counterparty: FIXTURE_SESSION_OTHER_ADDRESS,
    amount: '250.00',
    asset: 'XLM',
    dueAt: '2026-12-24T18:00:00.000Z',
    ...overrides,
  };
}

export function createFixtureRoleChecker(
  role: SessionRole | null = 'buyer',
  options: { allowed?: boolean; reason?: string } = {},
): RoleEligibilityChecker {
  return async (): Promise<RoleEligibility> => ({
    allowed: options.allowed ?? role !== null,
    role,
    ...(options.reason ? { reason: options.reason } : {}),
  });
}

export function createFixtureReauthenticate(
  address: string = FIXTURE_SESSION_ADDRESS,
  nowSeconds: number = FIXTURE_SESSION_NOW_SECONDS,
): () => Promise<ReauthenticationResult> {
  return async () => ({
    token: createFixtureSessionToken({
      primaryAddress: address,
      issuedAt: nowSeconds,
      expiresAt: nowSeconds + 3600,
      sessionId: 'session-fixture-renewed',
    }),
    linkedAddresses: [],
  });
}

export { SAFE_DRAFT_VERSION };
