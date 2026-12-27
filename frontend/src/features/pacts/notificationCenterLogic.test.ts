import { describe, expect, it } from 'vitest';
import {
  createLocalNotificationReadStateStore,
  dedupeNotifications,
  deriveNotificationCenterItems,
  selectVisibleNotifications,
} from './notificationCenterLogic';
import type { InboxAgreementItem } from './inboxTypes';
import type { NotificationCenterItem } from './notificationCenterTypes';

function item(
  pactId: string,
  overrides: Partial<NotificationCenterItem> = {},
): NotificationCenterItem {
  return {
    id: pactId,
    pactId,
    title: `Pact ${pactId}`,
    message: 'Status update',
    statusLabel: 'Funded',
    updatedAt: '2026-12-20T12:00:00Z',
    route: `/pacts/${pactId}`,
    kind: 'status',
    isObligation: false,
    freshness: 'fresh',
    ...overrides,
  };
}

describe('notification center logic (PACT-104 / #445)', () => {
  it('deduplicates by pact and keeps the newest event, with obligations winning exact ties', () => {
    const notifications = dedupeNotifications([
      item('pact-a', { updatedAt: '2026-12-20T11:00:00Z', message: 'Older' }),
      item('pact-a', { updatedAt: '2026-12-20T12:00:00Z', message: 'Newest' }),
      item('pact-b', { updatedAt: '2026-12-20T12:00:00Z', message: 'Status' }),
      item('pact-b', {
        updatedAt: '2026-12-20T12:00:00Z',
        message: 'Action required',
        isObligation: true,
        kind: 'reminder',
      }),
    ]);

    expect(notifications.map((notification) => notification.pactId)).toEqual(['pact-a', 'pact-b']);
    expect(notifications.find((notification) => notification.pactId === 'pact-a')?.message).toBe(
      'Newest',
    );
    expect(notifications.find((notification) => notification.pactId === 'pact-b')?.message).toBe(
      'Action required',
    );
  });

  it('derives actionable reminders from authorized inbox agreements', () => {
    const agreement: InboxAgreementItem = {
      pactId: 'pact-1',
      title: 'Design Audit',
      role: 'buyer',
      status: 'delivered',
      counterpartyAddress: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
      amountStroops: '100000000',
      assetCode: 'XLM',
      updatedAt: '2026-12-20T12:00:00Z',
      freshness: 'fresh',
      lastSyncedAt: '2026-12-20T12:00:00Z',
    };

    expect(deriveNotificationCenterItems([agreement])).toEqual([
      expect.objectContaining({
        pactId: 'pact-1',
        route: '/pacts/pact-1',
        kind: 'reminder',
        isObligation: true,
        message: 'Inspect the latest delivery revision and approve or request changes.',
      }),
    ]);
  });

  it('keeps read obligations visible in the unread view', () => {
    const obligation = item('pact-obligation', { isObligation: true, kind: 'reminder' });
    const status = item('pact-status');
    const readIds = new Set(['pact-obligation', 'pact-status']);

    expect(selectVisibleNotifications([obligation, status], readIds, true)).toEqual([obligation]);
  });

  it('loads and saves per-wallet read state through storage', async () => {
    const values = new Map<string, string>();
    const store = createLocalNotificationReadStateStore({
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, value),
    });

    await store.save('G-WALLET', ['pact-1']);
    expect(await store.load('G-WALLET')).toEqual(['pact-1']);
    expect(await store.load('G-OTHER')).toEqual([]);
  });
});
