import { describe, expect, it, vi } from 'vitest';
import { createHttpReceiptTransport } from './receiptApi';
import { ReceiptApiError } from './receiptTypes';
import { createFixtureReceipt, FIXTURE_PACT_ID, FIXTURE_TX_HASH } from './receiptFixtures';

const ACTOR = createFixtureReceipt().buyer;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('payment receipt HTTP transport (PACT-102)', () => {
  it('requests the versioned receipt with actor authentication and validates it', async () => {
    const receipt = createFixtureReceipt();
    const fetchImpl = vi.fn(async () => jsonResponse(receipt));
    const transport = createHttpReceiptTransport({
      baseUrl: 'https://api.example.test/',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    const result = await transport.fetchReceipt(FIXTURE_PACT_ID, ACTOR);
    expect(result?.receiptId).toBe(receipt.receiptId);
    expect(result?.explorerRef?.transactionHash).toBe(FIXTURE_TX_HASH);

    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`https://api.example.test/api/v1/pacts/${FIXTURE_PACT_ID}/receipt`);
    expect(init.method).toBe('GET');
    expect((init.headers as Record<string, string>)['X-Actor-Address']).toBe(ACTOR);
  });

  it('maps 404 to an empty receipt', async () => {
    const fetchImpl = vi.fn(async () => new Response('', { status: 404 }));
    const transport = createHttpReceiptTransport({
      baseUrl: 'https://api.example.test',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    await expect(transport.fetchReceipt(FIXTURE_PACT_ID, ACTOR)).resolves.toBeNull();
  });

  it('rejects a server receipt that leaks private evidence or links', async () => {
    const leaky = {
      ...createFixtureReceipt(),
      evidenceUrl: 'https://example.test/private-evidence',
    };
    const fetchImpl = vi.fn(async () => jsonResponse(leaky));
    const transport = createHttpReceiptTransport({
      baseUrl: 'https://api.example.test',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    await expect(transport.fetchReceipt(FIXTURE_PACT_ID, ACTOR)).rejects.toMatchObject({
      name: 'ReceiptApiError',
      code: 'VALIDATION',
      retryable: false,
    });
  });

  it('maps authentication, role, stale, server and network failures', async () => {
    const cases: Array<{ status: number; body?: unknown; code: string; retryable: boolean }> = [
      { status: 401, code: 'UNAUTHORIZED', retryable: false },
      { status: 403, code: 'FORBIDDEN', retryable: false },
      { status: 409, body: { code: 'STALE' }, code: 'STALE', retryable: true },
      { status: 409, code: 'CONFLICT', retryable: true },
      { status: 422, code: 'VALIDATION', retryable: false },
      { status: 503, code: 'SERVER', retryable: true },
    ];

    for (const testCase of cases) {
      const fetchImpl = vi.fn(async () =>
        testCase.body ? jsonResponse(testCase.body, testCase.status) : new Response('', { status: testCase.status }),
      );
      const transport = createHttpReceiptTransport({
        baseUrl: 'https://api.example.test',
        fetchImpl: fetchImpl as unknown as typeof fetch,
      });
      await expect(transport.fetchReceipt(FIXTURE_PACT_ID, ACTOR), String(testCase.status)).rejects.toMatchObject({
        code: testCase.code,
        retryable: testCase.retryable,
      });
    }

    const offline = createHttpReceiptTransport({
      baseUrl: 'https://api.example.test',
      fetchImpl: vi.fn(async () => {
        throw new TypeError('offline');
      }) as unknown as typeof fetch,
    });
    await expect(offline.fetchReceipt(FIXTURE_PACT_ID, ACTOR)).rejects.toMatchObject({
      code: 'NETWORK',
      retryable: true,
    });

    const aborted = createHttpReceiptTransport({
      baseUrl: 'https://api.example.test',
      fetchImpl: vi.fn(async () => {
        throw new DOMException('cancelled', 'AbortError');
      }) as unknown as typeof fetch,
    });
    await expect(aborted.fetchReceipt(FIXTURE_PACT_ID, ACTOR)).rejects.toBeInstanceOf(ReceiptApiError);
    await expect(aborted.fetchReceipt(FIXTURE_PACT_ID, ACTOR)).rejects.toMatchObject({
      code: 'ABORTED',
      retryable: false,
    });
  });
});
