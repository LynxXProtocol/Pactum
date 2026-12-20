import React, { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { redactDiagnosticError } from './disputeJourney';
import { deriveFreshnessMeta } from './inboxLogic';
import {
  selectVisibleNotifications,
  createLocalNotificationReadStateStore,
} from './notificationCenterLogic';
import type {
  NotificationCenterDataSource,
  NotificationCenterItem,
  NotificationPreferences,
  NotificationPreferencesInput,
  NotificationReadStateStore,
} from './notificationCenterTypes';

export interface NotificationCenterProps {
  walletAddress?: string | null;
  dataSource: NotificationCenterDataSource;
  readStateStore?: NotificationReadStateStore;
  onConnectWallet?: () => void;
  onSelectNotification?: (notification: NotificationCenterItem) => void;
  className?: string;
}

const DEFAULT_READ_STATE_STORE =
  typeof window === 'undefined' ? null : createLocalNotificationReadStateStore(window.localStorage);

function errorMessage(error: unknown, fallback: string): string {
  return redactDiagnosticError(error instanceof Error ? error.message : fallback);
}

export function NotificationCenter({
  walletAddress,
  dataSource,
  readStateStore = DEFAULT_READ_STATE_STORE ?? undefined,
  onConnectWallet,
  onSelectNotification,
  className = '',
}: NotificationCenterProps): React.ReactElement {
  const headingId = useId();
  const [notifications, setNotifications] = useState<NotificationCenterItem[]>([]);
  const [notificationsLoading, setNotificationsLoading] = useState(false);
  const [notificationsError, setNotificationsError] = useState<string | null>(null);
  const [notificationsNonce, setNotificationsNonce] = useState(0);
  const [preferences, setPreferences] = useState<NotificationPreferences | null>(null);
  const [preferencesLoading, setPreferencesLoading] = useState(false);
  const [preferencesError, setPreferencesError] = useState<string | null>(null);
  const [preferencesNonce, setPreferencesNonce] = useState(0);
  const [preferenceSaving, setPreferenceSaving] = useState(false);
  const [timezoneDraft, setTimezoneDraft] = useState('');
  const [readIds, setReadIds] = useState<ReadonlySet<string>>(new Set());
  const [readStateError, setReadStateError] = useState<string | null>(null);
  const [showUnreadOnly, setShowUnreadOnly] = useState(false);

  useEffect(() => {
    if (!walletAddress) {
      setNotifications([]);
      setNotificationsError(null);
      setNotificationsLoading(false);
      return;
    }

    const controller = new AbortController();
    let active = true;
    setNotificationsLoading(true);
    setNotificationsError(null);

    void dataSource
      .fetchNotifications({ walletAddress, signal: controller.signal })
      .then((items) => {
        if (active) setNotifications(items);
      })
      .catch((error: unknown) => {
        if (active && !(error instanceof DOMException && error.name === 'AbortError')) {
          setNotificationsError(errorMessage(error, 'Unable to load notifications.'));
        }
      })
      .finally(() => {
        if (active) setNotificationsLoading(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [walletAddress, dataSource, notificationsNonce]);

  useEffect(() => {
    if (!walletAddress) {
      setPreferences(null);
      setPreferencesError(null);
      setPreferencesLoading(false);
      return;
    }

    const controller = new AbortController();
    let active = true;
    setPreferencesLoading(true);
    setPreferencesError(null);

    void dataSource
      .fetchPreferences({ walletAddress, signal: controller.signal })
      .then((value) => {
        if (!active) return;
        setPreferences(value);
        setTimezoneDraft(value.timezone);
      })
      .catch((error: unknown) => {
        if (active && !(error instanceof DOMException && error.name === 'AbortError')) {
          setPreferencesError(errorMessage(error, 'Unable to load notification preferences.'));
        }
      })
      .finally(() => {
        if (active) setPreferencesLoading(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [walletAddress, dataSource, preferencesNonce]);

  useEffect(() => {
    if (!walletAddress || !readStateStore) {
      setReadIds(new Set());
      setReadStateError(null);
      return;
    }

    let active = true;
    setReadStateError(null);
    void readStateStore
      .load(walletAddress)
      .then((ids) => {
        if (active) setReadIds(new Set(ids));
      })
      .catch((error: unknown) => {
        if (active) setReadStateError(errorMessage(error, 'Unable to load read states.'));
      });

    return () => {
      active = false;
    };
  }, [walletAddress, readStateStore]);

  const saveReadIds = useCallback(
    async (nextIds: ReadonlySet<string>) => {
      if (!walletAddress || !readStateStore) return;
      await readStateStore.save(walletAddress, [...nextIds]);
      setReadIds(nextIds);
      setReadStateError(null);
    },
    [walletAddress, readStateStore],
  );

  const markRead = useCallback(
    async (notificationId: string) => {
      if (readIds.has(notificationId)) return;
      const nextIds = new Set(readIds);
      nextIds.add(notificationId);
      try {
        await saveReadIds(nextIds);
      } catch (error: unknown) {
        setReadStateError(errorMessage(error, 'Unable to save notification read state.'));
      }
    },
    [readIds, saveReadIds],
  );

  const markAllRead = useCallback(async () => {
    const nextIds = new Set(readIds);
    notifications.forEach((item) => nextIds.add(item.id));
    try {
      await saveReadIds(nextIds);
    } catch (error: unknown) {
      setReadStateError(errorMessage(error, 'Unable to save notification read state.'));
    }
  }, [notifications, readIds, saveReadIds]);

  const updatePreferences = useCallback(
    async (input: NotificationPreferencesInput) => {
      if (!walletAddress) return;
      setPreferenceSaving(true);
      setPreferencesError(null);
      try {
        const value = await dataSource.updatePreferences({ walletAddress }, input);
        setPreferences(value);
        setTimezoneDraft(value.timezone);
      } catch (error: unknown) {
        setPreferencesError(errorMessage(error, 'Unable to update notification preferences.'));
      } finally {
        setPreferenceSaving(false);
      }
    },
    [walletAddress, dataSource],
  );

  const visibleNotifications = useMemo(
    () => selectVisibleNotifications(notifications, readIds, showUnreadOnly),
    [notifications, readIds, showUnreadOnly],
  );
  const unreadCount = notifications.filter(
    (item) => item.isObligation || !readIds.has(item.id),
  ).length;

  if (!walletAddress) {
    return (
      <section
        aria-labelledby={headingId}
        data-testid="notification-center-disconnected"
        className={`rounded-2xl border border-slate-200 bg-white p-6 shadow-sm ${className}`.trim()}
      >
        <h2 id={headingId} className="text-lg font-semibold text-slate-900">
          Notification Center
        </h2>
        <p className="mt-2 text-sm text-slate-600">
          Connect your Stellar wallet to see authorized pact reminders and status updates.
        </p>
        {onConnectWallet && (
          <button
            type="button"
            onClick={onConnectWallet}
            className="mt-4 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-600"
          >
            Connect Wallet
          </button>
        )}
      </section>
    );
  }

  return (
    <section
      aria-labelledby={headingId}
      data-testid="notification-center"
      className={`rounded-2xl border border-slate-200 bg-white p-4 sm:p-6 shadow-sm space-y-4 ${className}`.trim()}
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h2 id={headingId} className="text-lg font-semibold text-slate-900">
            Notification Center
          </h2>
          <p className="mt-1 text-sm text-slate-600">
            Authorized pact reminders and status updates, with required obligations always visible.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setNotificationsNonce((value) => value + 1)}
          disabled={notificationsLoading}
          className="self-start rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          {notificationsLoading ? 'Refreshing...' : 'Refresh'}
        </button>
      </div>

      {readStateError && (
        <p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-800">
          {readStateError}
        </p>
      )}

      <div
        className="flex flex-wrap items-center gap-2"
        role="group"
        aria-label="Notification filter"
      >
        <button
          type="button"
          aria-pressed={!showUnreadOnly}
          onClick={() => setShowUnreadOnly(false)}
          className={`rounded-full border px-3 py-1 text-xs font-medium ${
            !showUnreadOnly
              ? 'border-indigo-600 bg-indigo-50 text-indigo-700'
              : 'border-slate-200 bg-white text-slate-600'
          }`}
        >
          All
        </button>
        <button
          type="button"
          aria-pressed={showUnreadOnly}
          onClick={() => setShowUnreadOnly(true)}
          className={`rounded-full border px-3 py-1 text-xs font-medium ${
            showUnreadOnly
              ? 'border-indigo-600 bg-indigo-50 text-indigo-700'
              : 'border-slate-200 bg-white text-slate-600'
          }`}
        >
          Unread ({unreadCount})
        </button>
        <button
          type="button"
          onClick={() => void markAllRead()}
          disabled={notifications.length === 0}
          className="ml-auto rounded-lg border border-slate-300 px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          Mark all read
        </button>
      </div>

      {notificationsLoading && (
        <div role="status" aria-busy="true" className="space-y-2 py-3">
          <p className="text-sm text-slate-600">Loading notifications...</p>
          <div className="h-16 animate-pulse rounded-xl bg-slate-100" aria-hidden="true" />
        </div>
      )}

      {!notificationsLoading && notificationsError && (
        <div
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-900"
        >
          <p className="font-medium">Unable to load notifications</p>
          <p className="mt-1 text-xs">{notificationsError}</p>
          <button
            type="button"
            onClick={() => setNotificationsNonce((value) => value + 1)}
            className="mt-3 rounded-lg bg-rose-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-rose-800"
          >
            Retry
          </button>
        </div>
      )}

      {!notificationsLoading && !notificationsError && visibleNotifications.length === 0 && (
        <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-6 text-center text-sm text-slate-600">
          {showUnreadOnly ? 'No unread notifications.' : 'No pact notifications yet.'}
        </div>
      )}

      {!notificationsLoading && !notificationsError && visibleNotifications.length > 0 && (
        <ul className="divide-y divide-slate-200">
          {visibleNotifications.map((item) => {
            const freshness = deriveFreshnessMeta(item.freshness, null, item.staleReason);
            return (
              <li key={item.id} className="py-4">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-slate-900">{item.title}</span>
                      <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-700">
                        {item.statusLabel}
                      </span>
                      {item.isObligation && (
                        <span className="rounded-full bg-rose-100 px-2 py-0.5 text-xs font-medium text-rose-800">
                          Action required
                        </span>
                      )}
                      <span
                        data-freshness={item.freshness}
                        className="rounded-full border border-slate-200 px-2 py-0.5 text-[11px] text-slate-600"
                      >
                        {freshness.label}
                      </span>
                    </div>
                    <p className="mt-2 text-sm text-slate-700">{item.message}</p>
                    <p className="mt-1 text-xs text-slate-500">Updated {item.updatedAt}</p>
                  </div>
                  <a
                    href={item.route}
                    onClick={(event) => {
                      void markRead(item.id);
                      if (onSelectNotification) {
                        event.preventDefault();
                        onSelectNotification(item);
                      }
                    }}
                    className="shrink-0 rounded-lg bg-indigo-600 px-3.5 py-2 text-center text-xs font-semibold text-white hover:bg-indigo-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-600"
                  >
                    Open pact
                  </a>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <div className="border-t border-slate-200 pt-4">
        <h3 className="text-sm font-semibold text-slate-900">Optional reminder preferences</h3>
        <p className="mt-1 text-xs text-slate-600">
          Required in-app settlement status remains enabled even when optional email reminders are
          off.
        </p>

        {preferencesLoading && (
          <p role="status" className="mt-3 text-sm text-slate-600">
            Loading preferences...
          </p>
        )}
        {preferencesError && (
          <div role="alert" className="mt-3 rounded-lg bg-rose-50 p-3 text-sm text-rose-800">
            <p>{preferencesError}</p>
            <button
              type="button"
              onClick={() => setPreferencesNonce((value) => value + 1)}
              className="mt-2 rounded-lg border border-rose-300 px-3 py-1 text-xs font-medium"
            >
              Retry preferences
            </button>
          </div>
        )}

        {!preferencesLoading && preferences && (
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <label className="flex items-center gap-3 text-sm text-slate-700">
              <input
                type="checkbox"
                checked={preferences.emailReminders}
                disabled={preferenceSaving}
                onChange={(event) =>
                  void updatePreferences({ emailReminders: event.currentTarget.checked })
                }
                className="h-4 w-4 rounded border-slate-300 text-indigo-600"
              />
              Optional email reminders
            </label>
            <label className="text-sm text-slate-700">
              IANA timezone
              <input
                type="text"
                value={timezoneDraft}
                disabled={preferenceSaving}
                onChange={(event) => setTimezoneDraft(event.currentTarget.value)}
                onBlur={() => {
                  if (timezoneDraft !== preferences.timezone) {
                    void updatePreferences({ timezone: timezoneDraft });
                  }
                }}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </label>
          </div>
        )}
      </div>
    </section>
  );
}
