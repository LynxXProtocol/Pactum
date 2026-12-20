import { describe, expect, it, vi } from 'vitest';
import {
  createDeterministicInboxDataSource,
  createHttpInboxDataSource,
  deriveFreshnessMeta,
  deriveNextAction,
  encodeInboxCursor,
  normalizeInboxPageSize,
  sanitizeInboxItem,
} from './inboxLogic';
import { InboxApiError, type InboxAgreementItem } from './inboxTypes';

const WALLET = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const COUNTERPARTY = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';

function makeItem(overrides: Partial<InboxAgreementItem> & { pactId: string }): InboxAgreementItem {
  return {
    title: `Agreement ${overrides.pactId}`,
    role: 'buyer',
    status: 'awaiting_funding',
    counterpartyAddress: COUNTERPARTY,
    amountStroops: '250000000',
    assetCode: 'XLM',
    updatedAt: '2026-12-19T10:00:00Z',
    freshness: 'fresh',
    lastSyncedAt: '2026-12-19T10:00:00Z',
    ...overrides,
  };
}

describe('Role-aware home inbox logic (PACT-099 / #440)', () => {
  it('derives role-specific next actions for buyer and seller across lifecycle states', () => {
    expect(deriveNextAction({ role: 'buyer', status: 'awaiting_acceptance' })).toMatchObject({
      kind: 'accept_terms',
      urgency: 'action_required',
    });
    expect(deriveNextAction({ role: 'seller', status: 'awaiting_acceptance' })).toMatchObject({
      kind: 'wait_counterparty',
      urgency: 'waiting_on_counterparty',
    });

    expect(deriveNextAction({ role: 'buyer', status: 'awaiting_funding' })).toMatchObject({
      kind: 'fund_escrow',
      urgency: 'action_required',
    });
    expect(deriveNextAction({ role: 'seller', status: 'awaiting_funding' })).toMatchObject({
      kind: 'wait_counterparty',
      urgency: 'waiting_on_counterparty',
    });

    expect(deriveNextAction({ role: 'seller', status: 'funded' })).toMatchObject({
      kind: 'submit_delivery',
      urgency: 'action_required',
    });
    expect(deriveNextAction({ role: 'buyer', status: 'funded' })).toMatchObject({
      kind: 'wait_counterparty',
      urgency: 'waiting_on_counterparty',
    });

    expect(deriveNextAction({ role: 'buyer', status: 'delivered' })).toMatchObject({
      kind: 'review_delivery',
      urgency: 'action_required',
    });
    expect(deriveNextAction({ role: 'seller', status: 'delivered' })).toMatchObject({
      kind: 'wait_counterparty',
      urgency: 'waiting_on_counterparty',
    });

    expect(deriveNextAction({ role: 'buyer', status: 'released' })).toMatchObject({
      kind: 'view_receipt',
      urgency: 'terminal',
    });
  });

  it('paginates deterministically without duplicates across pages and rejects stale cursors', async () => {
    const items: InboxAgreementItem[] = [
      makeItem({ pactId: 'pact-1', updatedAt: '2026-12-19T12:00:00Z' }),
      makeItem({ pactId: 'pact-2', updatedAt: '2026-12-19T11:00:00.500Z' }),
      makeItem({ pactId: 'pact-3', updatedAt: '2026-12-19T11:00:00Z' }),
      makeItem({ pactId: 'pact-4', updatedAt: '2026-12-19T09:00:00Z' }),
      makeItem({ pactId: 'pact-seller', role: 'seller', status: 'funded' }),
    ];

    expect(normalizeInboxPageSize(100)).toBe(50);
    expect(normalizeInboxPageSize(0)).toBe(1);

    const ds = createDeterministicInboxDataSource(items, { snapshotId: 'snap-1' });

    const page1 = await ds.fetchPage({
      walletAddress: WALLET,
      role: 'buyer',
      pageSize: 2,
      statusFilter: 'action_required',
    });
    expect(page1.items.map((i) => i.pactId)).toEqual(['pact-1', 'pact-2']);
    expect(page1.nextCursor).not.toBeNull();
    expect(page1.totalCount).toBe(4);

    const page2 = await ds.fetchPage({
      walletAddress: WALLET,
      role: 'buyer',
      pageSize: 2,
      cursor: page1.nextCursor,
      statusFilter: 'action_required',
    });
    expect(page2.items.map((i) => i.pactId)).toEqual(['pact-3', 'pact-4']);
    expect(page2.nextCursor).toBeNull();

    const staleCursor = encodeInboxCursor({
      updatedAt: '2026-12-19T11:00:00Z',
      pactId: 'pact-2',
      snapshotId: 'snap-old',
    });
    await expect(
      ds.fetchPage({
        walletAddress: WALLET,
        role: 'buyer',
        cursor: staleCursor,
      }),
    ).rejects.toMatchObject({ code: 'STALE_CURSOR' });
  });

  it('redacts sensitive secrets from stale reasons, titles, and HTTP network errors', async () => {
    const fakeSecret = 'S' + 'A2BCDEFGHIJKLMNOPQRSTUVWXYZ234567'.repeat(2).slice(0, 55);
    const sanitized = sanitizeInboxItem(
      makeItem({
        pactId: 'pact-sec',
        title: `Milestone ${fakeSecret}`,
        staleReason: `RPC failed for ${fakeSecret}`,
      }),
    );

    expect(sanitized.title).not.toContain(fakeSecret);
    expect(sanitized.staleReason).not.toContain(fakeSecret);

    const freshness = deriveFreshnessMeta('stale', null, `Indexer lag ${fakeSecret}`);
    expect(freshness.requiresRefresh).toBe(true);
    expect(freshness.description).not.toContain(fakeSecret);

    const failingFetch = vi.fn().mockRejectedValue(new Error(`timeout with ${fakeSecret}`));
    const httpDs = createHttpInboxDataSource('https://api.example.test', failingFetch);

    try {
      await httpDs.fetchPage({ walletAddress: WALLET, role: 'buyer' });
      expect.unreachable('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(InboxApiError);
      expect((err as InboxApiError).code).toBe('NETWORK');
      expect((err as InboxApiError).message).not.toContain(fakeSecret);
    }
  });
});
