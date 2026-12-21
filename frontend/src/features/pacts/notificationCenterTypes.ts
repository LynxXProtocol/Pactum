import type { InboxFreshnessState } from './inboxTypes';

export type NotificationCenterKind = 'reminder' | 'status';

export interface NotificationCenterItem {
  id: string;
  pactId: string;
  title: string;
  message: string;
  statusLabel: string;
  updatedAt: string;
  route: string;
  kind: NotificationCenterKind;
  isObligation: boolean;
  freshness: InboxFreshnessState;
  staleReason?: string | null;
}

export interface NotificationPreferences {
  address: string;
  emailReminders: boolean;
  timezone: string;
  unsubscribedAt: string | null;
  updatedAt: string;
  mandatoryInAppSettlementNotifications: true;
}

export interface NotificationPreferencesInput {
  emailReminders?: boolean;
  timezone?: string;
}

export interface NotificationCenterFetchRequest {
  walletAddress: string;
  signal?: AbortSignal;
}

export interface NotificationCenterDataSource {
  fetchNotifications(request: NotificationCenterFetchRequest): Promise<NotificationCenterItem[]>;
  fetchPreferences(request: NotificationCenterFetchRequest): Promise<NotificationPreferences>;
  updatePreferences(
    request: NotificationCenterFetchRequest,
    input: NotificationPreferencesInput,
  ): Promise<NotificationPreferences>;
}

export interface NotificationReadStateStore {
  load(walletAddress: string): Promise<readonly string[]>;
  save(walletAddress: string, notificationIds: readonly string[]): Promise<void>;
}
