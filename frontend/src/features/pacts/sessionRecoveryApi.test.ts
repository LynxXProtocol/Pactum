import { describe, expect, it, vi } from 'vitest';
import {
  createHttpRoleEligibilityChecker,
  SessionRoleApiError,
} from './sessionRecoveryApi';
import {
  FIXTURE_SESSION_ADDRESS,
  FIXTURE_SESSION_PACT_ID,
  createFixtureSessionToken,
} from './sessionRecoveryFixtures';

const TOKEN = createFixtureSessionToken();

function response(status: number, body?: unknown): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('PACT-106 role eligibility API boundary', () => {
  it('checks the pact access endpoint with the actor and fresh bearer token', async () => {
    const fetchImpl = vi.fn(async () => response(200, { allowed: true, role: 'buyer' }));
    const checker = createHttpRoleEligibilityChecker({
      baseUrl: 'https://api.example.test/',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const result = await checker({
      account: FIXTURE_SESSION_ADDRESS,
      token: TOKEN,
      pactId: FIXTURE_SESSION_PACT_ID,
    });
    expect(result).toEqual({ allowed: true, role: 'buyer' });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(
      `https://api.example.test/api/v1/pacts/${FIXTURE_SESSION_PACT_ID}/access`,
    );
    expect(init.headers).toMatchObject({
      'X-Actor-Address': FIXTURE_SESSION_ADDRESS,
      Authorization: `Bearer ${TOKEN}`,
    });
  });

  it('maps forbidden and not-found responses to explicit role denials', async () => {
    const forbidden = createHttpRoleEligibilityChecker({
      baseUrl: 'https://api.example.test',
      fetchImpl: (async () => response(403)) as unknown as typeof fetch,
    });
    expect(
      await forbidden({
        account: FIXTURE_SESSION_ADDRESS,
        token: TOKEN,
        pactId: FIXTURE_SESSION_PACT_ID,
      }),
    ).toEqual({ allowed: false, role: null, reason: 'forbidden' });

    const notFound = createHttpRoleEligibilityChecker({
      baseUrl: 'https://api.example.test',
      fetchImpl: (async () => response(404)) as unknown as typeof fetch,
    });
    expect(
      await notFound({
        account: FIXTURE_SESSION_ADDRESS,
        token: TOKEN,
        pactId: FIXTURE_SESSION_PACT_ID,
      }),
    ).toEqual({ allowed: false, role: null, reason: 'not_found' });
  });

  it('maps unauthorized, server, network and malformed responses to typed errors', async () => {
    const cases: Array<{
      name: string;
      fetchImpl: typeof fetch;
      code: string;
    }> = [
      {
        name: 'unauthorized',
        fetchImpl: (async () => response(401)) as unknown as typeof fetch,
        code: 'UNAUTHORIZED',
      },
      {
        name: 'server',
        fetchImpl: (async () => response(503)) as unknown as typeof fetch,
        code: 'SERVER',
      },
      {
        name: 'network',
        fetchImpl: (async () => {
          throw new Error('offline');
        }) as unknown as typeof fetch,
        code: 'NETWORK',
      },
      {
        name: 'malformed body',
        fetchImpl: (async () => response(200, { allowed: true, role: null })) as unknown as typeof fetch,
        code: 'INVALID_RESPONSE',
      },
      {
        name: 'unknown role',
        fetchImpl: (async () => response(200, { allowed: true, role: 'owner' })) as unknown as typeof fetch,
        code: 'INVALID_RESPONSE',
      },
      {
        name: 'bad json',
        fetchImpl: (async () => new Response('not json', { status: 200 })) as unknown as typeof fetch,
        code: 'INVALID_RESPONSE',
      },
    ];

    for (const entry of cases) {
      const checker = createHttpRoleEligibilityChecker({
        baseUrl: 'https://api.example.test',
        fetchImpl: entry.fetchImpl,
      });
      await expect(
        checker({
          account: FIXTURE_SESSION_ADDRESS,
          token: TOKEN,
          pactId: FIXTURE_SESSION_PACT_ID,
        }),
      ).rejects.toMatchObject({ name: 'SessionRoleApiError', code: entry.code });
      await expect(
        checker({
          account: FIXTURE_SESSION_ADDRESS,
          token: TOKEN,
          pactId: FIXTURE_SESSION_PACT_ID,
        }),
      ).rejects.toBeInstanceOf(SessionRoleApiError);
    }
  });
});
