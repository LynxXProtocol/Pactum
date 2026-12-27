// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import SessionRecoveryPanel, {
  type SessionRecoveryPanelProps,
} from './SessionRecoveryPanel';
import {
  clearPrivateDataOnLogout,
  listSafeDrafts,
  saveSafeDraft,
} from './sessionRecovery';
import {
  createFixtureRoleChecker,
  createFixtureSafeDraft,
  createFixtureSessionToken,
  FIXTURE_SESSION_ADDRESS,
  FIXTURE_SESSION_NOW_SECONDS,
  FIXTURE_SESSION_OTHER_ADDRESS,
  FIXTURE_SESSION_PACT_ID,
} from './sessionRecoveryFixtures';

const actEnvironment = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
actEnvironment.IS_REACT_ACT_ENVIRONMENT = true;

class FakeStorage implements Storage {
  private readonly values = new Map<string, string>();

  get length(): number {
    return this.values.size;
  }

  clear(): void {
    this.values.clear();
  }

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  key(index: number): string | null {
    return [...this.values.keys()][index] ?? null;
  }

  removeItem(key: string): void {
    this.values.delete(key);
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
}

interface MountedPanel {
  root: Root;
  container: HTMLDivElement;
}

const mounted: MountedPanel[] = [];

afterEach(() => {
  while (mounted.length > 0) {
    const panel = mounted.pop()!;
    act(() => panel.root.unmount());
    panel.container.remove();
  }
  vi.restoreAllMocks();
});

const NOW_MS = FIXTURE_SESSION_NOW_SECONDS * 1000;
const validToken = createFixtureSessionToken();
const expiredToken = createFixtureSessionToken({
  expiresAt: FIXTURE_SESSION_NOW_SECONDS - 10,
});

async function renderPanel(props: SessionRecoveryPanelProps): Promise<MountedPanel> {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  mounted.push({ root, container });
  await act(async () => {
    root.render(<SessionRecoveryPanel {...props} />);
    await Promise.resolve();
  });
  return { root, container };
}

async function rerenderPanel(
  panel: MountedPanel,
  props: SessionRecoveryPanelProps,
): Promise<void> {
  await act(async () => {
    panel.root.render(<SessionRecoveryPanel {...props} />);
    await Promise.resolve();
  });
}

async function waitFor<T>(check: () => T, timeoutMs = 1500): Promise<T> {
  const started = Date.now();
  for (;;) {
    try {
      return check();
    } catch (error) {
      if (Date.now() - started > timeoutMs) throw error;
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
    }
  }
}

function getButton(container: ParentNode, label: string): HTMLButtonElement {
  const button = Array.from(container.querySelectorAll('button')).find(
    (candidate) => candidate.textContent?.trim() === label,
  );
  if (!button) throw new Error(`Button not found: ${label}`);
  return button;
}

async function click(element: HTMLElement): Promise<void> {
  await act(async () => {
    element.click();
    await Promise.resolve();
  });
}

async function setInputValue(
  input: HTMLInputElement | HTMLSelectElement,
  value: string,
): Promise<void> {
  const prototype =
    input instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
  await act(async () => {
    setter?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await Promise.resolve();
  });
}

describe('SessionRecoveryPanel real interactions (PACT-106)', () => {
  it('lists an owner draft and resumes it after role eligibility is rechecked', async () => {
    const storage = new FakeStorage();
    saveSafeDraft(storage, createFixtureSafeDraft(), NOW_MS);
    const checker = vi.fn(createFixtureRoleChecker('buyer'));
    const { container } = await renderPanel({
      viewerAddress: FIXTURE_SESSION_ADDRESS,
      authToken: validToken,
      onReauthenticate: async () => ({ token: validToken }),
      checkRoleEligibility: checker,
      storage,
      sessionStorage: new FakeStorage(),
      now: () => NOW_MS,
    });

    await waitFor(() => expect(container.textContent).toContain(`Pact #${FIXTURE_SESSION_PACT_ID}`));
    expect(container.textContent).toContain('Session active');
    expect(container.textContent).toContain('Terms, evidence, signatures, tokens and keys are never stored.');

    await click(getButton(container, 'Resume draft'));
    await waitFor(() =>
      expect(container.textContent).toContain('Role eligibility was rechecked.'),
    );
    expect(checker).toHaveBeenCalledWith({
      account: FIXTURE_SESSION_ADDRESS,
      token: validToken,
      pactId: FIXTURE_SESSION_PACT_ID,
    });
  });

  it('reauthenticates an expired session before checking role and resuming the draft', async () => {
    const storage = new FakeStorage();
    saveSafeDraft(storage, createFixtureSafeDraft(), NOW_MS);
    const freshToken = createFixtureSessionToken({
      expiresAt: FIXTURE_SESSION_NOW_SECONDS + 7200,
    });
    const events: string[] = [];
    const onSetAuthSession = vi.fn((token: string) => {
      events.push(`set:${token === freshToken ? 'fresh' : 'other'}`);
    });
    const checker = vi.fn(async () => {
      events.push('role');
      return { allowed: true, role: 'buyer' as const };
    });
    const reauthenticate = vi.fn(async () => {
      events.push('reauth');
      return { token: freshToken, linkedAddresses: [] };
    });

    const { container } = await renderPanel({
      viewerAddress: FIXTURE_SESSION_ADDRESS,
      authToken: expiredToken,
      onReauthenticate: reauthenticate,
      onSetAuthSession,
      checkRoleEligibility: checker,
      storage,
      sessionStorage: new FakeStorage(),
      now: () => NOW_MS,
    });

    await waitFor(() => expect(container.textContent).toContain('Session expired'));
    expect(container.textContent).toContain('Sign in again');

    // Resuming a draft is a protected action: it must trigger reauthentication
    // itself before the role check, even if the user did not click Sign in again.
    await click(getButton(container, 'Resume draft'));
    await waitFor(() => expect(container.textContent).toContain('after reauthentication'));
    expect(onSetAuthSession).toHaveBeenCalledWith(freshToken, []);
    expect(container.textContent).toContain('Session active');
    expect(events).toEqual(['reauth', `set:fresh`, 'role']);
    expect(checker).toHaveBeenCalledWith({
      account: FIXTURE_SESSION_ADDRESS,
      token: freshToken,
      pactId: FIXTURE_SESSION_PACT_ID,
    });
  });

  it('reports reauthentication failure without running the role check', async () => {
    const storage = new FakeStorage();
    saveSafeDraft(storage, createFixtureSafeDraft(), NOW_MS);
    const checker = vi.fn(createFixtureRoleChecker('buyer'));
    const { container } = await renderPanel({
      viewerAddress: FIXTURE_SESSION_ADDRESS,
      authToken: expiredToken,
      onReauthenticate: async () => {
        throw new Error('Wallet prompt was cancelled.');
      },
      checkRoleEligibility: checker,
      storage,
      sessionStorage: new FakeStorage(),
      now: () => NOW_MS,
    });

    await waitFor(() => expect(container.textContent).toContain('Session expired'));
    await click(getButton(container, 'Sign in again'));
    await waitFor(() => expect(container.textContent).toContain('Wallet prompt was cancelled.'));
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      'Wallet prompt was cancelled.',
    );
    expect(checker).not.toHaveBeenCalled();
  });

  it('fails closed when the role changed or eligibility cannot be checked', async () => {
    const storage = new FakeStorage();
    saveSafeDraft(storage, createFixtureSafeDraft(), NOW_MS);
    const checker = vi.fn(createFixtureRoleChecker('seller'));
    const { container } = await renderPanel({
      viewerAddress: FIXTURE_SESSION_ADDRESS,
      authToken: validToken,
      checkRoleEligibility: checker,
      storage,
      sessionStorage: new FakeStorage(),
      now: () => NOW_MS,
    });
    await waitFor(() => expect(container.textContent).toContain('Resume draft'));
    await click(getButton(container, 'Resume draft'));
    await waitFor(() =>
      expect(container.textContent).toContain('Your role on this pact changed.'),
    );
    expect(container.textContent).not.toContain('Role eligibility was rechecked.');

    await rerenderPanel(
      { root: mounted[mounted.length - 1]!.root, container },
      {
        viewerAddress: FIXTURE_SESSION_ADDRESS,
        authToken: validToken,
        storage,
        sessionStorage: new FakeStorage(),
        now: () => NOW_MS,
      },
    );
    await click(getButton(container, 'Resume draft'));
    await waitFor(() =>
      expect(container.textContent).toContain('Role eligibility could not be checked.'),
    );
  });

  it('hides another account drafts after an account change and recovers for the new account', async () => {
    const storage = new FakeStorage();
    saveSafeDraft(storage, createFixtureSafeDraft(), NOW_MS);
    saveSafeDraft(
      storage,
      createFixtureSafeDraft({
        ownerAddress: FIXTURE_SESSION_OTHER_ADDRESS,
        pactId: 'pact-other-account',
        role: 'seller',
      }),
      NOW_MS,
    );
    const props: SessionRecoveryPanelProps = {
      viewerAddress: FIXTURE_SESSION_ADDRESS,
      authToken: validToken,
      onReauthenticate: async () => ({ token: validToken }),
      onSetAuthSession: vi.fn(),
      checkRoleEligibility: vi.fn(createFixtureRoleChecker('buyer')),
      storage,
      sessionStorage: new FakeStorage(),
      now: () => NOW_MS,
    };
    const panel = await renderPanel(props);
    await waitFor(() =>
      expect(panel.container.textContent).toContain(`Pact #${FIXTURE_SESSION_PACT_ID}`),
    );

    const otherToken = createFixtureSessionToken({
      primaryAddress: FIXTURE_SESSION_OTHER_ADDRESS,
    });
    await rerenderPanel(panel, {
      ...props,
      viewerAddress: FIXTURE_SESSION_OTHER_ADDRESS,
      authToken: otherToken,
      onReauthenticate: async () => ({ token: otherToken }),
    });

    await waitFor(() =>
      expect(panel.container.textContent).toContain('Wallet account changed.'),
    );
    expect(panel.container.textContent).toContain('previous account');
    expect(panel.container.textContent).not.toContain(`Pact #${FIXTURE_SESSION_PACT_ID}`);
    await waitFor(() => expect(panel.container.textContent).toContain('Pact #pact-other-account'));

    const reauthenticate = vi.fn(async () => ({ token: otherToken }));
    await rerenderPanel(panel, {
      ...props,
      viewerAddress: FIXTURE_SESSION_OTHER_ADDRESS,
      authToken: expiredToken,
      onReauthenticate: reauthenticate,
      checkRoleEligibility: vi.fn(createFixtureRoleChecker('seller')),
    });
    await click(getButton(panel.container, 'Sign in again'));
    await waitFor(() => expect(panel.container.textContent).toContain('Session renewed.'));
    expect(reauthenticate).toHaveBeenCalledTimes(1);
    expect(panel.container.textContent).not.toContain(`Pact #${FIXTURE_SESSION_PACT_ID}`);
  });

  it('saves a safe draft without private fields and preserves it on logout cleanup', async () => {
    const storage = new FakeStorage();
    const sessionStorage = new FakeStorage();
    storage.setItem('pactum.private.terms-copy', 'private agreement text');
    sessionStorage.setItem('pactum_auth_session', '{"token":"secret"}');
    const onLogout = vi.fn();
    const { container } = await renderPanel({
      viewerAddress: FIXTURE_SESSION_ADDRESS,
      authToken: validToken,
      onLogout,
      storage,
      sessionStorage,
      now: () => NOW_MS,
      checkRoleEligibility: createFixtureRoleChecker('buyer'),
    });

    await waitFor(() => expect(container.textContent).toContain('No safe drafts saved for this account.'));
    expect(container.querySelector('#session-draft-terms')).toBeNull();
    expect(container.querySelector('#session-draft-evidence')).toBeNull();

    await setInputValue(
      container.querySelector('#session-draft-pact-id') as HTMLInputElement,
      FIXTURE_SESSION_PACT_ID,
    );
    await setInputValue(
      container.querySelector('#session-draft-counterparty') as HTMLInputElement,
      FIXTURE_SESSION_OTHER_ADDRESS,
    );
    await setInputValue(container.querySelector('#session-draft-amount') as HTMLInputElement, '125.50');
    await setInputValue(container.querySelector('#session-draft-asset') as HTMLInputElement, 'xlm');
    await click(getButton(container, 'Save safe draft'));

    await waitFor(() =>
      expect(container.textContent).toContain(`Safe draft for pact #${FIXTURE_SESSION_PACT_ID} saved`),
    );
    const drafts = listSafeDrafts(storage, FIXTURE_SESSION_ADDRESS);
    expect(drafts).toHaveLength(1);
    expect(drafts[0]).toMatchObject({
      pactId: FIXTURE_SESSION_PACT_ID,
      counterparty: FIXTURE_SESSION_OTHER_ADDRESS,
      amount: '125.50',
      asset: 'XLM',
    });
    expect(JSON.stringify(drafts)).not.toContain('private agreement text');

    await click(getButton(container, 'Log out and clear private data'));
    expect(onLogout).toHaveBeenCalledTimes(1);
    expect(storage.getItem('pactum.private.terms-copy')).toBeNull();
    expect(sessionStorage.getItem('pactum_auth_session')).toBeNull();
    expect(listSafeDrafts(storage, FIXTURE_SESSION_ADDRESS)).toHaveLength(1);
    expect(container.textContent).toContain('Private session data was cleared.');
  });

  it('keeps direct logout cleanup idempotent and handles unavailable storage', () => {
    expect(clearPrivateDataOnLogout(undefined, undefined)).toEqual({ removedKeys: [] });
  });
});
