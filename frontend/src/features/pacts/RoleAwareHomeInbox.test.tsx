// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { RoleAwareHomeInbox } from './RoleAwareHomeInbox';
import { createDeterministicInboxDataSource } from './inboxLogic';
import { InboxApiError, type InboxAgreementItem, type InboxDataSource } from './inboxTypes';

const WALLET = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const SELLER = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const BUYER = 'GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ';

const FIXTURES: InboxAgreementItem[] = [
  {
    pactId: 'pact-buyer-1',
    title: 'Design Audit Milestone',
    role: 'buyer',
    status: 'delivered',
    counterpartyAddress: SELLER,
    amountStroops: '250000000',
    assetCode: 'XLM',
    updatedAt: '2026-12-19T12:00:00Z',
    freshness: 'fresh',
    lastSyncedAt: '2026-12-19T12:00:00Z',
  },
  {
    pactId: 'pact-buyer-2',
    title: 'Escrow Setup Sprint',
    role: 'buyer',
    status: 'awaiting_funding',
    counterpartyAddress: SELLER,
    amountStroops: '100000000',
    assetCode: 'XLM',
    updatedAt: '2026-12-19T11:00:00Z',
    freshness: 'reconciling',
    lastSyncedAt: '2026-12-19T11:00:00Z',
  },
  {
    pactId: 'pact-buyer-3',
    title: 'Waiting On Seller Delivery',
    role: 'buyer',
    status: 'funded',
    counterpartyAddress: SELLER,
    amountStroops: '50000000',
    assetCode: 'XLM',
    updatedAt: '2026-12-19T10:00:00Z',
    freshness: 'fresh',
    lastSyncedAt: '2026-12-19T10:00:00Z',
  },
  {
    pactId: 'pact-seller-1',
    title: 'Soroban Contract Integration',
    role: 'seller',
    status: 'funded',
    counterpartyAddress: BUYER,
    amountStroops: '500000000',
    assetCode: 'XLM',
    updatedAt: '2026-12-19T12:30:00Z',
    freshness: 'fresh',
    lastSyncedAt: '2026-12-19T12:30:00Z',
  },
];

describe('RoleAwareHomeInbox (PACT-099 / #440)', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('renders explicit wallet-disconnected state without fetching', () => {
    const fetchPage = vi.fn();
    const onConnect = vi.fn();

    render(
      <RoleAwareHomeInbox
        walletAddress={null}
        dataSource={{ fetchPage }}
        onConnectWallet={onConnect}
      />,
    );

    expect(screen.getByTestId('pact-inbox-disconnected')).toBeDefined();
    expect(fetchPage).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Connect Wallet' }));
    expect(onConnect).toHaveBeenCalledTimes(1);
  });

  it('separates buyer and seller views, displays freshness indicators, and supports stable pagination', async () => {
    const dataSource = createDeterministicInboxDataSource(FIXTURES, {
      freshness: 'stale',
      staleReason: 'Indexer is 4 ledgers behind.',
    });
    const onSelect = vi.fn();

    render(
      <RoleAwareHomeInbox
        walletAddress={WALLET}
        dataSource={dataSource}
        pageSize={1}
        onSelectAgreement={onSelect}
      />,
    );

    // Page 1 of buyer action-required agreements (2 total: pact-buyer-1, pact-buyer-2)
    expect(await screen.findByTestId('inbox-row-pact-buyer-1')).toBeDefined();
    expect(screen.getByTestId('inbox-stale-banner').textContent).toContain('4 ledgers behind');
    expect(screen.getByTestId('inbox-page-indicator').textContent).toContain('Page 1 of 2');

    // Click primary action on page 1
    fireEvent.click(screen.getByRole('button', { name: 'Review delivery' }));
    expect(onSelect).toHaveBeenCalledWith(
      expect.objectContaining({ pactId: 'pact-buyer-1' }),
      expect.objectContaining({ kind: 'review_delivery', urgency: 'action_required' }),
    );

    // Advance to page 2 -> pact-buyer-2
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByTestId('inbox-row-pact-buyer-2')).toBeDefined();
    expect(screen.getByTestId('inbox-page-indicator').textContent).toContain('Page 2 of 2');

    // Go back to page 1 -> pact-buyer-1
    fireEvent.click(screen.getByRole('button', { name: 'Previous' }));
    expect(await screen.findByTestId('inbox-row-pact-buyer-1')).toBeDefined();

    // Switch to Seller Inbox tab -> shows seller's actionable agreement
    fireEvent.click(screen.getByRole('tab', { name: 'Seller Inbox' }));
    expect(await screen.findByTestId('inbox-row-pact-seller-1')).toBeDefined();
    expect(screen.getByRole('button', { name: 'Submit delivery' })).toBeDefined();
  });

  it('renders error state with retry and empty state cleanly', async () => {
    const fetchPage = vi
      .fn<InboxDataSource['fetchPage']>()
      .mockRejectedValueOnce(new InboxApiError('NETWORK', 'Connection reset'))
      .mockResolvedValueOnce({
        items: [],
        nextCursor: null,
        totalCount: 0,
        actionRequiredCount: 0,
        snapshotId: 'snap-empty',
        freshness: 'fresh',
        syncedAt: '2026-12-19T12:00:00Z',
      });

    render(<RoleAwareHomeInbox walletAddress={WALLET} dataSource={{ fetchPage }} />);

    expect(await screen.findByTestId('inbox-error')).toBeDefined();
    expect(screen.getByText('Connection reset')).toBeDefined();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => {
      expect(screen.getByTestId('inbox-empty').textContent).toContain(
        'No buyer agreements need your action right now.',
      );
    });
  });

  it('resets pagination cursor when walletAddress changes and when shared statusFilter changes', async () => {
    const dataSource = createDeterministicInboxDataSource(FIXTURES);
    const { rerender } = render(
      <RoleAwareHomeInbox walletAddress={WALLET} dataSource={dataSource} pageSize={1} />,
    );

    expect(await screen.findByTestId('inbox-row-pact-buyer-1')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByTestId('inbox-row-pact-buyer-2')).toBeDefined();

    // Switch to Seller tab, change shared filter to All agreements, return to Buyer -> must reset to page 1
    fireEvent.click(screen.getByRole('tab', { name: 'Seller Inbox' }));
    expect(await screen.findByTestId('inbox-row-pact-seller-1')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'All agreements' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Buyer Inbox' }));
    expect(await screen.findByTestId('inbox-row-pact-buyer-1')).toBeDefined();
    expect(screen.getByTestId('inbox-page-indicator').textContent).toContain('Page 1 of 3');

    // Advance to page 2, then switch wallet -> must reset to page 1 without sending old cursor
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByTestId('inbox-row-pact-buyer-2')).toBeDefined();

    rerender(<RoleAwareHomeInbox walletAddress={BUYER} dataSource={dataSource} pageSize={1} />);
    expect(await screen.findByTestId('inbox-row-pact-buyer-1')).toBeDefined();
    expect(screen.getByTestId('inbox-page-indicator').textContent).toContain('Page 1 of 3');
  });
});
