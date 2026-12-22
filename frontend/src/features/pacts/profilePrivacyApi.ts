/**
 * Transport layer for profile privacy settings (PACT-131).
 *
 * Implements against the PACT-122 / PACT-129 agreed interface.  When those
 * backends are not yet deployed, callers inject a stub transport for testing.
 */

import type { ProfilePrivacySettings } from './profilePrivacyTypes';
import { DEFAULT_PRIVACY_SETTINGS, ProfilePrivacyError } from './profilePrivacyTypes';

export interface ProfilePrivacyTransport {
  load(address: string, signal?: AbortSignal): Promise<ProfilePrivacySettings>;
  save(address: string, settings: ProfilePrivacySettings, signal?: AbortSignal): Promise<void>;
}

export function createHttpProfilePrivacyTransport(
  baseUrl = '/api/v1/profile',
): ProfilePrivacyTransport {
  return {
    async load(address, signal) {
      const res = await fetch(`${baseUrl}/${encodeURIComponent(address)}/privacy`, { signal })
        .catch(() => {
          throw new ProfilePrivacyError('NETWORK', 'Failed to reach the privacy settings endpoint', { retryable: true });
        });
      if (res.status === 404) return { ...DEFAULT_PRIVACY_SETTINGS };
      if (!res.ok) {
        throw new ProfilePrivacyError('LOAD_FAILED', `Server returned ${res.status}`, { retryable: res.status >= 500 });
      }
      return res.json();
    },

    async save(address, settings, signal) {
      const res = await fetch(`${baseUrl}/${encodeURIComponent(address)}/privacy`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(settings),
        signal,
      }).catch(() => {
        throw new ProfilePrivacyError('NETWORK', 'Failed to reach the privacy settings endpoint', { retryable: true });
      });
      if (!res.ok) {
        throw new ProfilePrivacyError('SAVE_FAILED', `Server returned ${res.status}`, { retryable: res.status >= 500 });
      }
    },
  };
}

/** In-memory transport for tests and storybook. */
export function createStubProfilePrivacyTransport(
  initial: ProfilePrivacySettings = { ...DEFAULT_PRIVACY_SETTINGS },
): ProfilePrivacyTransport & { current: ProfilePrivacySettings } {
  const stub = {
    current: { ...initial },
    async load() {
      return { ...stub.current };
    },
    async save(_address: string, settings: ProfilePrivacySettings) {
      stub.current = { ...settings };
    },
  };
  return stub;
}
