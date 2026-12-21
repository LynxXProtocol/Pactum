export type PasskeyUnavailableReason =
  'insecure_context' | 'api_unavailable' | 'platform_authenticator_unavailable';

export interface PasskeyCapabilityResult {
  supported: boolean;
  reason?: PasskeyUnavailableReason;
}

export interface PasskeyCapabilityDetector {
  detect(): Promise<PasskeyCapabilityResult>;
}

export interface PasskeyCapabilityEnvironment {
  isSecureContext: boolean;
  PublicKeyCredential?: {
    isUserVerifyingPlatformAuthenticatorAvailable?: () => Promise<boolean>;
  };
}

export function createBrowserPasskeyCapabilityDetector(
  environment?: PasskeyCapabilityEnvironment,
): PasskeyCapabilityDetector {
  return {
    async detect(): Promise<PasskeyCapabilityResult> {
      const target =
        environment ??
        (typeof window === 'undefined'
          ? null
          : (window as unknown as PasskeyCapabilityEnvironment));

      if (!target) {
        throw new Error('Passkey capability cannot be checked outside a browser.');
      }
      if (!target.isSecureContext) {
        return { supported: false, reason: 'insecure_context' };
      }
      if (!target.PublicKeyCredential) {
        return { supported: false, reason: 'api_unavailable' };
      }

      const checkPlatformAuthenticator =
        target.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable;
      if (typeof checkPlatformAuthenticator !== 'function') {
        return { supported: false, reason: 'platform_authenticator_unavailable' };
      }

      const available = await checkPlatformAuthenticator.call(target.PublicKeyCredential);
      return available
        ? { supported: true }
        : { supported: false, reason: 'platform_authenticator_unavailable' };
    },
  };
}
