import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ProfilePrivacyView, type ProfilePrivacyViewProps } from './ProfilePrivacyPanel';
import type { ProfilePrivacySettings } from './profilePrivacyTypes';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function readyState(
  saved: ProfilePrivacySettings,
  draft?: Partial<ProfilePrivacySettings>,
  overrides?: { saving?: boolean; saveError?: string | null },
): ProfilePrivacyViewProps['state'] {
  return {
    kind: 'ready' as const,
    saved,
    draft: { ...saved, publicFields: [...saved.publicFields], ...draft },
    saving: overrides?.saving ?? false,
    saveError: overrides?.saveError ?? null,
  };
}

function render(state: ProfilePrivacyViewProps['state']): string {
  return renderToStaticMarkup(<ProfilePrivacyView state={state} onRetry={() => {}} />);
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('ProfilePrivacyPanel view (#383)', () => {
  it('shows wallet-disconnected guidance when state is disconnected', () => {
    const html = render({ kind: 'disconnected' });
    expect(html).toContain('Connect your wallet');
    expect(html).toContain('role="alert"');
  });

  it('shows a loading indicator while settings are being fetched', () => {
    const html = render({ kind: 'loading' });
    expect(html).toContain('Loading privacy settings');
  });

  it('shows an error banner with retry when load fails', () => {
    const html = render({ kind: 'error', message: 'Network timeout', retryable: true });
    expect(html).toContain('Network timeout');
    expect(html).toContain('Retry');
  });

  it('does not show retry when error is not retryable', () => {
    const html = render({ kind: 'error', message: 'Forbidden', retryable: false });
    expect(html).toContain('Forbidden');
    expect(html).not.toContain('Retry');
  });

  it('renders private profile with no field checkboxes', () => {
    const html = render(readyState({ visibility: 'private', publicFields: [] }));
    expect(html).toContain('Private');
    expect(html).not.toContain('Completed pacts');
    expect(html).not.toContain('On-chain permanence');
  });

  it('renders public profile with field checkboxes and on-chain permanence warning', () => {
    const html = render(
      readyState(
        { visibility: 'public', publicFields: ['completedPactCount', 'onTimeRate'] },
      ),
    );
    expect(html).toContain('Public');
    expect(html).toContain('Completed pacts');
    expect(html).toContain('On-time rate');
    expect(html).toContain('On-chain permanence');
  });

  it('shows the revocation notice when the saved profile is public', () => {
    const html = render(
      readyState({ visibility: 'public', publicFields: ['completedPactCount'] }),
    );
    expect(html).toContain('Revocation');
    expect(html).toContain('Revoke public profile');
  });

  it('does not show revoke button when saved profile is private', () => {
    const html = render(readyState({ visibility: 'private', publicFields: [] }));
    expect(html).not.toContain('Revoke public profile');
  });

  it('disables save button when there are no changes', () => {
    const html = render(
      readyState({ visibility: 'private', publicFields: [] }),
    );
    expect(html).toContain('disabled=""');
  });

  it('shows saving state with aria-busy', () => {
    const html = render(
      readyState(
        { visibility: 'private', publicFields: [] },
        { visibility: 'public', publicFields: ['onTimeRate'] },
        { saving: true },
      ),
    );
    expect(html).toContain('Saving');
    expect(html).toContain('aria-busy="true"');
  });

  it('displays save error banner', () => {
    const html = render(
      readyState(
        { visibility: 'private', publicFields: [] },
        { visibility: 'public', publicFields: ['onTimeRate'] },
        { saveError: 'Server returned 500' },
      ),
    );
    expect(html).toContain('Server returned 500');
  });

  it('previews all five public fields with descriptions', () => {
    const html = render(
      readyState({
        visibility: 'public',
        publicFields: [
          'completedPactCount',
          'onTimeRate',
          'disputeRate',
          'distinctCounterparties',
          'memberSince',
        ],
      }),
    );
    expect(html).toContain('Completed pacts');
    expect(html).toContain('On-time rate');
    expect(html).toContain('Dispute rate');
    expect(html).toContain('Distinct counterparties');
    expect(html).toContain('Member since');
    expect(html).toContain('Total number of successfully completed pacts');
  });

  it('uses role attributes so status is not communicated by colour alone', () => {
    const html = render(
      readyState({ visibility: 'public', publicFields: ['completedPactCount'] }),
    );
    expect(html).toContain('role="region"');
    expect(html).toContain('role="status"');
    expect(html).toContain('role="note"');
  });

  it('renders narrow-screen-safe layout (flex-wrap on actions)', () => {
    const html = render(
      readyState({ visibility: 'public', publicFields: ['completedPactCount'] }),
    );
    expect(html).toContain('flex-wrap:wrap');
  });
});
