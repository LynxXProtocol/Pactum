import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  acceptInvitation,
  createDraft,
  createInvitation,
  listPacts,
  previewInvitation,
} from '../../../../frontend-dashboard-remote/src/lib/repeatPacts';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe('repeat pact API client', () => {
  it('authenticates draft creation and copies only the submitted permitted terms', async () => {
    const response = { id: 'new-pact-id', currentVersion: 1 };
    const calls: Array<[RequestInfo | URL, RequestInit | undefined]> = [];
    globalThis.fetch = async (input, options) => {
      calls.push([input, options]);
      return new Response(JSON.stringify(response), { status: 201 });
    };
    const terms = {
      title: 'Repeat job',
      description: 'Deliver the updated website pages.',
      amountMinor: 50000,
      currency: 'USDC',
      dueAt: '2027-01-10T00:00:00.000Z',
    };

    await createDraft('session-token', terms);

    const [url, options] = calls[0];
    expect(options).toBeDefined();
    if (!options) throw new Error('Expected pact creation to set fetch options.');
    expect(url).toContain('/api/pacts');
    expect(options.method).toBe('POST');
    expect(new Headers(options.headers).get('Authorization')).toBe('Bearer session-token');
    expect(options.body).toBe(JSON.stringify({ terms }));
  });

  it('pins invitations to the intended buyer and accepts the displayed version', async () => {
    const calls: Array<[RequestInfo | URL, RequestInit | undefined]> = [];
    globalThis.fetch = async (input, options) => {
      calls.push([input, options]);
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };

    await createInvitation('seller-session', 'pact/2', 'GBUYER');
    await previewInvitation('buyer-session', 'secret/token');
    await acceptInvitation('buyer-session', 'secret/token', 3);

    expect(calls.map(([url, init]) => ({ url, init }))).toEqual([
      expect.objectContaining({
        url: expect.stringContaining('/api/pacts/pact%2F2/invitations'),
        init: expect.objectContaining({ body: JSON.stringify({ intendedBuyer: 'GBUYER' }) }),
      }),
      expect.objectContaining({
        url: expect.stringContaining('/api/pacts/invitations/secret%2Ftoken'),
      }),
      expect.objectContaining({
        url: expect.stringContaining('/api/pacts/invitations/secret%2Ftoken/accept'),
        init: expect.objectContaining({ body: JSON.stringify({ expectedVersion: 3 }) }),
      }),
    ]);
  });

  it('surfaces stale or unauthorized API failures with stable codes', async () => {
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ error: 'STALE_VERSION', message: 'Draft changed.' }), {
        status: 409,
      });

    await expect(listPacts('session-token')).rejects.toMatchObject({
      code: 'STALE_VERSION',
      status: 409,
      message: 'Draft changed.',
    });
  });
});
