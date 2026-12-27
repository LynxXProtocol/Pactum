import type { InboxDataSource, InboxPageRequest, InboxPageResponse } from './inboxTypes';
import { deriveNotificationCenterItems } from './notificationCenterLogic';
import type {
  NotificationCenterDataSource,
  NotificationCenterFetchRequest,
  NotificationPreferences,
} from './notificationCenterTypes';

export interface HttpNotificationCenterDataSourceOptions {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  getAuthHeaders?: () => Record<string, string>;
}

function authHeaders(getAuthHeaders: () => Record<string, string>): Record<string, string> {
  return getAuthHeaders();
}

async function fetchAllInboxItems(
  dataSource: InboxDataSource,
  request: NotificationCenterFetchRequest,
): Promise<InboxPageResponse['items']> {
  const items: InboxPageResponse['items'] = [];

  for (const role of ['buyer', 'seller'] as const) {
    let cursor: string | null = null;
    let nextCursor: string | null;
    const seenCursors = new Set<string>();

    do {
      if (cursor && seenCursors.has(cursor)) {
        throw new Error(`Inbox pagination repeated cursor for ${role}.`);
      }
      if (cursor) seenCursors.add(cursor);

      const page = await dataSource.fetchPage({
        walletAddress: request.walletAddress,
        role,
        cursor,
        pageSize: 50,
        statusFilter: 'all',
        signal: request.signal,
      } satisfies InboxPageRequest);

      items.push(...page.items);
      nextCursor = page.nextCursor;
      cursor = nextCursor;
    } while (nextCursor);
  }

  return items;
}

function parsePreferences(raw: unknown): NotificationPreferences {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Notification preferences response is invalid.');
  }

  const value = raw as Record<string, unknown>;
  if (
    typeof value.address !== 'string' ||
    typeof value.emailReminders !== 'boolean' ||
    typeof value.timezone !== 'string' ||
    (value.unsubscribedAt !== null && typeof value.unsubscribedAt !== 'string') ||
    typeof value.updatedAt !== 'string' ||
    value.mandatoryInAppSettlementNotifications !== true
  ) {
    throw new Error('Notification preferences response is invalid.');
  }

  return {
    address: value.address,
    emailReminders: value.emailReminders,
    timezone: value.timezone,
    unsubscribedAt: value.unsubscribedAt as string | null,
    updatedAt: value.updatedAt,
    mandatoryInAppSettlementNotifications: true,
  };
}

export function createHttpNotificationCenterDataSource(
  inboxDataSource: InboxDataSource,
  options: HttpNotificationCenterDataSourceOptions = {},
): NotificationCenterDataSource {
  const baseUrl = (options.baseUrl ?? '').replace(/\/+$/, '');
  const fetchImpl = options.fetchImpl ?? fetch;
  const getAuthHeaders = options.getAuthHeaders ?? (() => ({}));

  return {
    async fetchNotifications(request) {
      const agreements = await fetchAllInboxItems(inboxDataSource, request);
      return deriveNotificationCenterItems(agreements);
    },
    async fetchPreferences(request) {
      const response = await fetchImpl(`${baseUrl}/api/notifications/preferences`, {
        method: 'GET',
        credentials: 'include',
        headers: {
          Accept: 'application/json',
          ...authHeaders(getAuthHeaders),
        },
        signal: request.signal,
      });
      if (!response.ok) {
        throw new Error(`Notification preferences request failed (HTTP ${response.status}).`);
      }
      return parsePreferences(await response.json());
    },
    async updatePreferences(request, input) {
      const response = await fetchImpl(`${baseUrl}/api/notifications/preferences`, {
        method: 'PATCH',
        credentials: 'include',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          ...authHeaders(getAuthHeaders),
        },
        body: JSON.stringify(input),
        signal: request.signal,
      });
      if (!response.ok) {
        throw new Error(`Notification preferences update failed (HTTP ${response.status}).`);
      }
      return parsePreferences(await response.json());
    },
  };
}
