import { describe, expect, it, vi } from 'vitest';
import { createHttpSellerAgreementTransport } from './sellerAgreementApi';
import { SellerAgreementApiError, type SellerAuthContext } from './sellerAgreementTypes';

const AUTH: SellerAuthContext = {
  address: 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
  authToken: 'bearer-jwt-token',
  networkPassphrase: 'Test SDF Network ; September 2015',
  sessionEpoch: 1,
};

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('sellerAgreementApi HTTP transport (#502 / PACT-094)', () => {
  it('blocks calls when wallet or auth token is missing before making network requests', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const transport = createHttpSellerAgreementTransport({
      baseUrl: 'https://api.pactum.test',
      fetchImpl: fetchMock,
    });

    await expect(
      transport.createDraft(
        {
          terms: {
            title: 'T',
            description: 'D',
            amountMinor: 100,
            currency: 'XLM',
            dueAt: '2026-12-28T12:00:00.000Z',
          },
          resolver: null,
        },
        { ...AUTH, address: '' },
      ),
    ).rejects.toMatchObject({ code: 'WALLET_REQUIRED' });

    await expect(
      transport.getPact('pact-1', { ...AUTH, authToken: null }),
    ).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends bearer authorization and unwraps createDraft, updateDraft, invitations, and revoke calls', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse(201, {
          id: 'pact-1',
          seller: AUTH.address,
          buyer: null,
          resolver: null,
          status: 'draft',
          currentVersion: 1,
          acceptedVersion: null,
          termsHash: 'a'.repeat(64),
          terms: {
            title: 'Audit',
            description: 'Deliver audit',
            amountMinor: 1000,
            currency: 'XLM',
            dueAt: '2026-12-28T12:00:00.000Z',
          },
          createdAt: '2026-12-21T12:00:00.000Z',
          updatedAt: '2026-12-21T12:00:00.000Z',
          acceptedAt: null,
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse(201, {
          invitation: {
            id: 'inv-1',
            pactId: 'pact-1',
            version: 1,
            termsHash: 'a'.repeat(64),
            tokenPrefix: 'pkt_1234',
            createdBy: AUTH.address,
            intendedBuyer: null,
            expiresAt: '2026-12-22T12:00:00.000Z',
            revokedAt: null,
            acceptedAt: null,
            acceptedBy: null,
            createdAt: '2026-12-21T12:00:00.000Z',
          },
          token: 'secret-token-value',
        }),
      )
      .mockResolvedValueOnce(jsonResponse(200, { invitations: [] }))
      .mockResolvedValueOnce(
        jsonResponse(200, {
          id: 'inv-1',
          pactId: 'pact-1',
          version: 1,
          termsHash: 'a'.repeat(64),
          tokenPrefix: 'pkt_1234',
          createdBy: AUTH.address,
          intendedBuyer: null,
          expiresAt: '2026-12-22T12:00:00.000Z',
          revokedAt: '2026-12-21T12:05:00.000Z',
          acceptedAt: null,
          acceptedBy: null,
          createdAt: '2026-12-21T12:00:00.000Z',
        }),
      );

    const transport = createHttpSellerAgreementTransport({
      baseUrl: 'https://api.pactum.test/',
      fetchImpl: fetchMock,
    });

    const created = await transport.createDraft(
      {
        terms: {
          title: 'Audit',
          description: 'Deliver audit',
          amountMinor: 1000,
          currency: 'XLM',
          dueAt: '2026-12-28T12:00:00.000Z',
        },
        resolver: null,
      },
      AUTH,
    );
    expect(created.id).toBe('pact-1');

    const issued = await transport.createInvitation(
      { pactId: 'pact-1', expiresInSeconds: 3600, intendedBuyer: null },
      AUTH,
    );
    expect(issued.token).toBe('secret-token-value');

    expect(await transport.listInvitations('pact-1', AUTH)).toEqual([]);

    const revoked = await transport.revokeInvitation({ pactId: 'pact-1', invitationId: 'inv-1' }, AUTH);
    expect(revoked.revokedAt).toBeTruthy();

    expect(fetchMock.mock.calls[0]?.[0]).toBe('https://api.pactum.test/api/pacts');
    expect((fetchMock.mock.calls[0]?.[1]?.headers as Record<string, string>)?.Authorization).toBe(
      'Bearer bearer-jwt-token',
    );
  });

  it('maps STALE_VERSION, PACT_FROZEN, INVITATION_ALREADY_ACCEPTED, and 503 unavailability cleanly', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse(409, { error: 'STALE_VERSION', message: 'stale' }))
      .mockResolvedValueOnce(jsonResponse(409, { error: 'PACT_FROZEN', message: 'frozen' }))
      .mockResolvedValueOnce(
        jsonResponse(409, { error: 'INVITATION_ALREADY_ACCEPTED', message: 'accepted' }),
      )
      .mockResolvedValueOnce(jsonResponse(503, { error: 'DOWN', message: 'down' }));

    const transport = createHttpSellerAgreementTransport({
      baseUrl: 'https://api.pactum.test',
      fetchImpl: fetchMock,
    });

    await expect(
      transport.updateDraft(
        {
          pactId: 'pact-1',
          expectedVersion: 1,
          terms: {
            title: 'A',
            description: 'B',
            amountMinor: 100,
            currency: 'XLM',
            dueAt: '2026-12-28T12:00:00.000Z',
          },
        },
        AUTH,
      ),
    ).rejects.toMatchObject({ code: 'STALE_VERSION', retryable: true });

    await expect(
      transport.updateDraft(
        {
          pactId: 'pact-1',
          expectedVersion: 2,
          terms: {
            title: 'A',
            description: 'B',
            amountMinor: 100,
            currency: 'XLM',
            dueAt: '2026-12-28T12:00:00.000Z',
          },
        },
        AUTH,
      ),
    ).rejects.toMatchObject({ code: 'PACT_FROZEN', retryable: false });

    await expect(
      transport.revokeInvitation({ pactId: 'pact-1', invitationId: 'inv-1' }, AUTH),
    ).rejects.toBeInstanceOf(SellerAgreementApiError);

    await expect(transport.getPact('pact-1', AUTH)).rejects.toMatchObject({
      code: 'UNAVAILABLE',
      retryable: true,
    });
  });
});
