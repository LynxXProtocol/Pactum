// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { PasskeyOnboardingPanel } from './PasskeyOnboardingPanel';
import type { PasskeyCapabilityDetector } from './passkeyOnboarding';

const WALLET = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';

function detector(detect: PasskeyCapabilityDetector['detect']): PasskeyCapabilityDetector {
  return { detect };
}

describe('PasskeyOnboardingPanel (PACT-110 / #452)', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('renders an explicit disconnected state without checking capability', () => {
    const detect = vi.fn();

    render(
      <PasskeyOnboardingPanel
        walletAddress={null}
        capabilityDetector={detector(detect)}
        onChooseExistingWallet={vi.fn()}
      />,
    );

    expect(screen.getByTestId('passkey-onboarding-disconnected')).toBeDefined();
    expect(detect).not.toHaveBeenCalled();
  });

  it('offers the existing-wallet path when passkey capability is unavailable', async () => {
    const onChooseExistingWallet = vi.fn();
    const detect = vi.fn().mockResolvedValue({
      supported: false,
      reason: 'platform_authenticator_unavailable',
    });

    render(
      <PasskeyOnboardingPanel
        walletAddress={WALLET}
        capabilityDetector={detector(detect)}
        onChooseExistingWallet={onChooseExistingWallet}
      />,
    );

    expect(await screen.findByTestId('passkey-onboarding-unavailable')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Use existing wallet' }));
    expect(onChooseExistingWallet).toHaveBeenCalledTimes(1);
  });

  it('shows enrollment and recovery guidance when passkey support is available', async () => {
    const detect = vi.fn().mockResolvedValue({ supported: true });

    render(
      <PasskeyOnboardingPanel
        walletAddress={WALLET}
        capabilityDetector={detector(detect)}
        authorityPanel={<div>Authority controls fixture</div>}
      />,
    );

    expect(await screen.findByText('Passkey support detected')).toBeDefined();
    expect(screen.getByText('Authority controls fixture')).toBeDefined();
    expect(screen.getByText('1. Enroll')).toBeDefined();
    expect(screen.getByText('3. Recover')).toBeDefined();
  });

  it('shows a retryable capability error', async () => {
    const detect = vi
      .fn()
      .mockRejectedValueOnce(new Error('Capability check failed'))
      .mockResolvedValueOnce({ supported: true });

    render(
      <PasskeyOnboardingPanel
        walletAddress={WALLET}
        capabilityDetector={detector(detect)}
        authorityPanel={<div>Authority controls fixture</div>}
      />,
    );

    expect(await screen.findByText('Capability check failed')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Retry capability check' }));
    await waitFor(() => {
      expect(screen.getByText('Passkey support detected')).toBeDefined();
    });
  });
});
