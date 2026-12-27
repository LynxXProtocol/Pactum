// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NotificationCenter } from './NotificationCenter';
import type {
  NotificationCenterDataSource,
  NotificationCenterItem,
  NotificationPreferences,
  NotificationReadStateStore,
} from './notificationCenterTypes';

const WALLET = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';

const OBLIGATION: NotificationCenterItem = {
  id: 'pact-obligation',
  pactId: 'pact-obligation',
  title: 'Design Audit',
  message: 'Review the latest delivery.',
  statusLabel: 'Delivered',
  updatedAt: '2026-12-20T12:00:00Z',
  route: '/pacts/pact-obligation',
  kind: 'reminder',
  isObligation: true,
  freshness: 'fresh',
};

const STATUS: NotificationCenterItem = {
  id: 'pact-status',
  pactId: 'pact-status',
  title: 'Escrow Setup',
  message: 'Waiting for buyer funding.',
  statusLabel: 'Awaiting funding',
  updatedAt: '2026-12-20T11:00:00Z',
  route: '/pacts/pact-status',
  kind: 'status',
  isObligation: false,
  freshness: 'reconciling',
};

const PREFERENCES: NotificationPreferences = {
  address: WALLET,
  emailReminders: false,
  timezone: 'UTC',
  unsubscribedAt: null,
  updatedAt: '2026-12-20T12:00:00Z',
  mandatoryInAppSettlementNotifications: true,
};

function createDataSource(): NotificationCenterDataSource {
  return {
    fetchNotifications: vi.fn().mockResolvedValue([OBLIGATION, STATUS]),
    fetchPreferences: vi.fn().mockResolvedValue(PREFERENCES),
    updatePreferences: vi.fn().mockImplementation(
      async (_request, input) =>
        ({
          ...PREFERENCES,
          ...input,
        }) satisfies NotificationPreferences,
    ),
  };
}

function createReadStateStore(): NotificationReadStateStore {
  return {
    load: vi.fn().mockResolvedValue([OBLIGATION.id, STATUS.id]),
    save: vi.fn().mockResolvedValue(undefined),
  };
}

describe('NotificationCenter (PACT-104 / #445)', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('renders an explicit disconnected state without fetching', () => {
    const dataSource = createDataSource();
    const onConnect = vi.fn();

    render(
      <NotificationCenter
        walletAddress={null}
        dataSource={dataSource}
        readStateStore={createReadStateStore()}
        onConnectWallet={onConnect}
      />,
    );

    expect(screen.getByTestId('notification-center-disconnected')).toBeDefined();
    expect(dataSource.fetchNotifications).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Connect Wallet' }));
    expect(onConnect).toHaveBeenCalledTimes(1);
  });

  it('keeps read obligations visible in unread mode and supports preference updates', async () => {
    const dataSource = createDataSource();
    const readStateStore = createReadStateStore();

    render(
      <NotificationCenter
        walletAddress={WALLET}
        dataSource={dataSource}
        readStateStore={readStateStore}
      />,
    );

    expect(await screen.findByText('Review the latest delivery.')).toBeDefined();
    expect(screen.getByText('Waiting for buyer funding.')).toBeDefined();

    fireEvent.click(screen.getByRole('button', { name: 'Unread (1)' }));
    expect(screen.getByText('Review the latest delivery.')).toBeDefined();
    expect(screen.queryByText('Waiting for buyer funding.')).toBeNull();

    const emailToggle = await screen.findByRole('checkbox', {
      name: 'Optional email reminders',
    });
    expect((emailToggle as HTMLInputElement).checked).toBe(false);
    fireEvent.click(emailToggle);

    await waitFor(() => {
      expect(dataSource.updatePreferences).toHaveBeenCalledWith(
        { walletAddress: WALLET },
        { emailReminders: true },
      );
    });
    await waitFor(() => expect((emailToggle as HTMLInputElement).checked).toBe(true));
  });

  it('shows explicit notification and preference failures with retry actions', async () => {
    const dataSource = createDataSource();
    vi.mocked(dataSource.fetchNotifications).mockRejectedValueOnce(
      new Error('Notification service unavailable'),
    );
    vi.mocked(dataSource.fetchPreferences).mockRejectedValueOnce(
      new Error('Preferences service unavailable'),
    );

    render(
      <NotificationCenter
        walletAddress={WALLET}
        dataSource={dataSource}
        readStateStore={createReadStateStore()}
      />,
    );

    expect(await screen.findByText('Notification service unavailable')).toBeDefined();
    expect(await screen.findByText('Preferences service unavailable')).toBeDefined();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Retry preferences' })).toBeDefined();
  });
});
