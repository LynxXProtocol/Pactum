import React, { useEffect, useId, useState, type ReactNode } from 'react';
import {
  createBrowserPasskeyCapabilityDetector,
  type PasskeyCapabilityDetector,
  type PasskeyCapabilityResult,
  type PasskeyUnavailableReason,
} from './passkeyOnboarding';

export interface PasskeyOnboardingPanelProps {
  walletAddress?: string | null;
  capabilityDetector?: PasskeyCapabilityDetector;
  onChooseExistingWallet?: () => void;
  authorityPanel?: ReactNode;
  className?: string;
}

const BROWSER_CAPABILITY_DETECTOR = createBrowserPasskeyCapabilityDetector();

const UNAVAILABLE_MESSAGES: Record<PasskeyUnavailableReason, string> = {
  insecure_context:
    'Passkey enrollment requires a secure HTTPS context. Continue with your existing Stellar wallet.',
  api_unavailable:
    'This browser does not expose passkey APIs. Continue with your existing Stellar wallet.',
  platform_authenticator_unavailable:
    'No supported device authenticator is available. Continue with your existing Stellar wallet.',
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Unable to check passkey support.';
}

export function PasskeyOnboardingPanel({
  walletAddress,
  capabilityDetector = BROWSER_CAPABILITY_DETECTOR,
  onChooseExistingWallet,
  authorityPanel,
  className = '',
}: PasskeyOnboardingPanelProps): React.ReactElement {
  const headingId = useId();
  const [capability, setCapability] = useState<PasskeyCapabilityResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);

  useEffect(() => {
    if (!walletAddress) {
      setCapability(null);
      setError(null);
      setLoading(false);
      return;
    }

    let active = true;
    setLoading(true);
    setError(null);
    void capabilityDetector
      .detect()
      .then((result) => {
        if (active) setCapability(result);
      })
      .catch((caught: unknown) => {
        if (active) setError(errorMessage(caught));
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [walletAddress, capabilityDetector, retryNonce]);

  const existingWalletButton = (
    <button
      type="button"
      onClick={onChooseExistingWallet}
      disabled={!onChooseExistingWallet}
      className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
    >
      Use existing wallet
    </button>
  );

  if (!walletAddress) {
    return (
      <section
        aria-labelledby={headingId}
        data-testid="passkey-onboarding-disconnected"
        className={`rounded-2xl border border-slate-200 bg-white p-6 shadow-sm ${className}`.trim()}
      >
        <h2 id={headingId} className="text-lg font-semibold text-slate-900">
          Optional passkey onboarding
        </h2>
        <p className="mt-2 text-sm text-slate-600">
          Connect an existing Stellar wallet before enrolling or recovering a device authority.
        </p>
        <div className="mt-4">{existingWalletButton}</div>
      </section>
    );
  }

  return (
    <section
      aria-labelledby={headingId}
      data-testid="passkey-onboarding"
      className={`rounded-2xl border border-slate-200 bg-white p-4 sm:p-6 shadow-sm space-y-4 ${className}`.trim()}
    >
      <div>
        <h2 id={headingId} className="text-lg font-semibold text-slate-900">
          Optional passkey onboarding
        </h2>
        <p className="mt-1 text-sm text-slate-600">
          Passkeys are optional. Enroll a supported device, keep a second device for recovery, or
          continue with an existing Stellar wallet.
        </p>
      </div>

      {loading && (
        <div
          role="status"
          aria-busy="true"
          className="rounded-xl bg-slate-50 p-4 text-sm text-slate-600"
        >
          Checking passkey support...
        </div>
      )}

      {!loading && error && (
        <div
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-900"
        >
          <p className="font-medium">Unable to check passkey support</p>
          <p className="mt-1 text-xs">{error}</p>
          <button
            type="button"
            onClick={() => setRetryNonce((value) => value + 1)}
            className="mt-3 rounded-lg bg-rose-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-rose-800"
          >
            Retry capability check
          </button>
        </div>
      )}

      {!loading && !error && capability && !capability.supported && (
        <div
          role="status"
          data-testid="passkey-onboarding-unavailable"
          className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950"
        >
          <p className="font-medium">Passkey support unavailable</p>
          <p className="mt-1 text-xs">
            {UNAVAILABLE_MESSAGES[capability.reason ?? 'api_unavailable']}
          </p>
          <div className="mt-3">{existingWalletButton}</div>
        </div>
      )}

      {!loading && !error && capability?.supported && (
        <div className="space-y-4">
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-950">
            <p className="font-medium">Passkey support detected</p>
            <p className="mt-1 text-xs">
              This browser and device can verify a platform authenticator. Enrollment remains
              optional and requires an existing connected wallet.
            </p>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <div className="rounded-xl border border-slate-200 p-3 text-xs text-slate-700">
              <strong className="block text-slate-900">1. Enroll</strong>
              Add a primary device authority using the controls below.
            </div>
            <div className="rounded-xl border border-slate-200 p-3 text-xs text-slate-700">
              <strong className="block text-slate-900">2. Add backup</strong>
              Add a second supported device before relying on recovery.
            </div>
            <div className="rounded-xl border border-slate-200 p-3 text-xs text-slate-700">
              <strong className="block text-slate-900">3. Recover</strong>
              Mark lost devices and enroll a replacement with a surviving authority.
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-slate-600">
              Supported constraints: secure HTTPS context, browser passkey API, and platform
              authenticator verification.
            </span>
            {existingWalletButton}
          </div>

          {authorityPanel ?? (
            <div
              role="status"
              className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-4 text-sm text-slate-600"
            >
              Authority controls are unavailable in this view. Continue with an existing wallet.
            </div>
          )}
        </div>
      )}
    </section>
  );
}
