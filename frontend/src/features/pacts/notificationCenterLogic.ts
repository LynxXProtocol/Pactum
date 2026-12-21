import { deriveNextAction, formatInboxStatusLabel } from './inboxLogic';
import type { InboxAgreementItem } from './inboxTypes';
import type { NotificationCenterItem, NotificationReadStateStore } from './notificationCenterTypes';

export const NOTIFICATION_READ_STATE_STORAGE_PREFIX = 'pactum.notification-read-state.v1';

export function buildAuthorizedPactRoute(pactId: string): string {
  return `/pacts/${encodeURIComponent(pactId)}`;
}

/**
 * Keeps one current notification per pact. A newer event wins; for an exact
 * timestamp tie, an action-required obligation wins over a status-only update.
 */
export function dedupeNotifications(
  items: readonly NotificationCenterItem[],
): NotificationCenterItem[] {
  const byPact = new Map<string, NotificationCenterItem>();

  for (const item of items) {
    const current = byPact.get(item.pactId);
    if (!current) {
      byPact.set(item.pactId, item);
      continue;
    }

    const itemTime = Date.parse(item.updatedAt);
    const currentTime = Date.parse(current.updatedAt);
    const itemIsNewer = itemTime > currentTime;
    const isExactTie = itemTime === currentTime;
    const itemWinsTie = isExactTie && item.isObligation && !current.isObligation;

    if (itemIsNewer || itemWinsTie) {
      byPact.set(item.pactId, item);
    }
  }

  return [...byPact.values()].sort(
    (a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || a.pactId.localeCompare(b.pactId),
  );
}

export function deriveNotificationCenterItems(
  agreements: readonly InboxAgreementItem[],
): NotificationCenterItem[] {
  return dedupeNotifications(
    agreements.map((item) => {
      const nextAction = deriveNextAction(item);
      const isObligation = nextAction.urgency === 'action_required';

      return {
        id: item.pactId,
        pactId: item.pactId,
        title: item.title,
        message: nextAction.description,
        statusLabel: formatInboxStatusLabel(item.status),
        updatedAt: item.updatedAt,
        route: buildAuthorizedPactRoute(item.pactId),
        kind: isObligation ? 'reminder' : 'status',
        isObligation,
        freshness: item.freshness,
        staleReason: item.staleReason,
      };
    }),
  );
}

export function selectVisibleNotifications(
  notifications: readonly NotificationCenterItem[],
  readIds: ReadonlySet<string>,
  showUnreadOnly: boolean,
): NotificationCenterItem[] {
  if (!showUnreadOnly) return [...notifications];
  return notifications.filter((item) => item.isObligation || !readIds.has(item.id));
}

export function createLocalNotificationReadStateStore(
  storage: Pick<Storage, 'getItem' | 'setItem'>,
): NotificationReadStateStore {
  const storageKey = (walletAddress: string) =>
    `${NOTIFICATION_READ_STATE_STORAGE_PREFIX}:${walletAddress}`;

  return {
    async load(walletAddress): Promise<readonly string[]> {
      const raw = storage.getItem(storageKey(walletAddress));
      if (!raw) return [];

      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) {
        throw new Error('Saved notification read state is invalid.');
      }

      return parsed.filter((value): value is string => typeof value === 'string');
    },
    async save(walletAddress, notificationIds): Promise<void> {
      storage.setItem(storageKey(walletAddress), JSON.stringify(notificationIds));
    },
  };
}
