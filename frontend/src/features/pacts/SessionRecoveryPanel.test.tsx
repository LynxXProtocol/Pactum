import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { evaluateSession, type SafePactDraft, type SessionEvaluation } from './sessionRecovery';
import { SessionRecoveryView, type SessionRecoveryViewProps } from './SessionRecoveryPanel';
import {
  createFixtureSafeDraft,
  createFixtureSessionToken,
  FIXTURE_SESSION_ADDRESS,
  FIXTURE_SESSION_NOW_SECONDS,
  FIXTURE_SESSION_OTHER_ADDRESS,
  FIXTURE_SESSION_PACT_ID,
} from './sessionRecoveryFixtures';

const NOW = FIXTURE_SESSION_NOW_SECONDS;

function draft(overrides: Partial<SafePactDraft> = {}): SafePactDraft {
  return {
    version: 'pact-session-draft.v1',
    ...createFixtureSafeDraft(),
    updatedAt: '2026-12-16T12:00:00.000Z',
    ...overrides,
  };
}

function viewProps(overrides: Partial<SessionRecoveryViewProps> = {}): SessionRecoveryViewProps {
  const token = createFixtureSessionToken();
  return {
    viewerAddress: FIXTURE_SESSION_ADDRESS,
    session: evaluateSession({
      address: FIXTURE_SESSION_ADDRESS,
      token,
      nowSeconds: NOW,
    }),
    drafts: [draft()],
    draftsLoading: false,
    draftsError: null,
    busy: null,
    notice: null,
    error: null,
    accountChangedFrom: null,
    canReauthenticate: true,
    onLogout: () => {},
    form: {
      pactId: FIXTURE_SESSION_PACT_ID,
      role: 'buyer',
      step: 'review',
      counterparty: '',
      amount: '',
      asset: '',
      dueAt: '',
    },
    ...overrides,
  };
}

function render(overrides: Partial<SessionRecoveryViewProps> = {}): string {
  return renderToStaticMarkup(<SessionRecoveryView {...viewProps(overrides)} />);
}

describe('SessionRecoveryView deterministic states (PACT-106)', () => {
  it('shows an explicit wallet-disconnected state without draft controls', () => {
    const html = render({
      viewerAddress: null,
      session: evaluateSession({ address: null, token: null }),
      drafts: [],
    });
    expect(html).toContain('Wallet disconnected.');
    expect(html).not.toContain('Save a safe draft');
    expect(html).not.toContain('session-draft-pact-id');
  });

  it('shows expired, missing and invalid sessions with accessible recovery actions', () => {
    const expired = render({
      session: evaluateSession({
        address: FIXTURE_SESSION_ADDRESS,
        token: createFixtureSessionToken({ expiresAt: NOW - 1 }),
        nowSeconds: NOW,
      }),
    });
    expect(expired).toContain('Session expired');
    expect(expired).toContain('Sign in again');
    expect(expired).toContain('role="status"');

    const missing = render({
      session: evaluateSession({ address: FIXTURE_SESSION_ADDRESS, token: null }),
      canReauthenticate: false,
      drafts: [],
    });
    expect(missing).toContain('Sign-in required');
    expect(missing).toContain('Wallet sign-in is not available in this view');
    expect(missing).not.toContain('>Sign in again<');
  });

  it('shows account-change recovery while keeping previous account drafts hidden', () => {
    const session: SessionEvaluation = evaluateSession({
      address: FIXTURE_SESSION_OTHER_ADDRESS,
      token: createFixtureSessionToken(),
      nowSeconds: NOW,
    });
    const html = render({
      viewerAddress: FIXTURE_SESSION_OTHER_ADDRESS,
      session,
      accountChangedFrom: FIXTURE_SESSION_ADDRESS,
      drafts: [],
    });
    expect(html).toContain('Account changed');
    expect(html).toContain('Drafts owned by the previous account stay hidden');
    expect(html).toContain('No safe drafts saved for this account.');
  });

  it('keeps the account-change notice visible on an active session for the new account', () => {
    const html = render({ accountChangedFrom: FIXTURE_SESSION_ADDRESS, drafts: [] });
    expect(html).toContain('Session active');
    expect(html).toContain('Wallet account changed. Drafts from the previous account remain hidden.');
  });

  it('renders the ready state, safe draft cards, role action and privacy note', () => {
    const html = render();
    expect(html).toContain('Session active');
    expect(html).toContain('Safe local drafts');
    expect(html).toContain(`Pact #${FIXTURE_SESSION_PACT_ID}`);
    expect(html).toContain('Resume draft');
    expect(html).toContain('Reauthentication and a fresh role check run before this draft is resumed.');
    expect(html).toContain('Terms, evidence, signatures, tokens and keys are never stored.');
    expect(html).toContain('id="session-draft-pact-id"');
    expect(html).not.toContain('session-draft-terms');
    expect(html).not.toContain('session-draft-evidence');
  });

  it('renders loading, empty, error and notice states accessibly', () => {
    const loading = render({ drafts: [], draftsLoading: true });
    expect(loading).toContain('aria-busy="true"');
    expect(loading).toContain('Loading saved drafts');

    const empty = render({ drafts: [] });
    expect(empty).toContain('No safe drafts saved for this account.');

    const error = render({ error: 'Role eligibility could not be checked.' });
    expect(error).toContain('role="alert"');
    expect(error).toContain('Role eligibility could not be checked.');
    expect(error).toContain('Log out and clear private data');

    const storageError = render({ drafts: [], draftsError: 'Could not read local drafts.' });
    expect(storageError).toContain('Could not read local drafts.');
  });
});
