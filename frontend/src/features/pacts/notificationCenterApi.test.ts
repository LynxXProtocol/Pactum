import { describe, expect, it, vi } from 'vitest';
import { createHttpNotificationCenterDataSource } from './notificationCenterApi';
import type { InboxDataSource, InboxPageResponse } from './inboxTypes';

const WALLET = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';

function page(items: InboxPageResponse['items'], nextCursor: string | null): InboxPageResponse {
  return {
    items,
    nextCursor,
    totalCount: items.length,
    actionRequiredCount: items.filter((item) => item.status === 'delivered').length,
    snapshotId: 'snapshot',
    freshness: 'fresh',
    syncedAt: '2026-12-20T12:00:00Z',
  };
}

describe('createHttpNotificationCenterDataSource (PACT-104 / #445)', () => {
  it('paginates authorized inbox roles, deduplicates pact updates, and uses auth headers', async () => {
    const agreement = {
      pactId: 'pact-1',
      title: 'Design Audit',
      role: 'buyer' as const,
      status: 'delivered' as const,
      counterpartyAddress: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
      amountStroops: '100000000',
      assetCode: 'XLM',
      updatedAt: '2026-12-20T12:00:00Z',
      freshness: 'fresh' as const,
    };
    const fetchPage = vi.fn<InboxDataSource['fetchPage']>().mockImplementation(async (request) => {
      if (request.role === 'buyer' && request.cursor === null) {
        return page([agreement], 'buyer-next');
      }
      if (request.role === 'buyer' && request.cursor === 'buyer-next') {
        return page([{ ...agreement, updatedAt: '2026-12-20T13:00:00Z' }], null);
      }
      return page([], null);
    });
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue({
      ok: true,
      status: 200,
      json: vi.fn().mockResolvedValue({
        address: WALLET,
        emailReminders: false,
        timezone: 'UTC',
        unsubscribedAt: null,
        updatedAt: '2026-12-20T12:00:00Z',
        mandatoryInAppSettlementNotifications: true,
      }),
    } as unknown as Response);
    const dataSource = createHttpNotificationCenterDataSource(
      { fetchPage },
      {
        baseUrl: 'https://api.example',
        fetchImpl,
        getAuthHeaders: () => ({ Authorization: 'Bearer test-token' }),
      },
    );

    await expect(dataSource.fetchNotifications({ walletAddress: WALLET })).resolves.toEqual([
      expect.objectContaining({
        pactId: 'pact-1',
        updatedAt: '2026-12-20T13:00:00Z',
      }),
    ]);
    expect(fetchPage).toHaveBeenCalledTimes(3);

    await expect(dataSource.fetchPreferences({ walletAddress: WALLET })).resolves.toEqual(
      expect.objectContaining({ emailReminders: false, timezone: 'UTC' }),
    );
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://api.example/api/notifications/preferences',
      expect.objectContaining({
        method: 'GET',
        headers: expect.objectContaining({ Authorization: 'Bearer test-token' }),
      }),
    );
  });
});
