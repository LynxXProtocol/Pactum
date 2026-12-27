import { describe, expect, it } from 'vitest';
import { createBrowserPasskeyCapabilityDetector } from './passkeyOnboarding';

describe('passkey capability detection (PACT-110 / #452)', () => {
  it('fails closed for insecure contexts and missing APIs', async () => {
    await expect(
      createBrowserPasskeyCapabilityDetector({
        isSecureContext: false,
        PublicKeyCredential: {
          isUserVerifyingPlatformAuthenticatorAvailable: async () => true,
        },
      }).detect(),
    ).resolves.toEqual({ supported: false, reason: 'insecure_context' });

    await expect(
      createBrowserPasskeyCapabilityDetector({
        isSecureContext: true,
      }).detect(),
    ).resolves.toEqual({ supported: false, reason: 'api_unavailable' });
  });

  it('reports platform authenticator availability and propagates check failures', async () => {
    await expect(
      createBrowserPasskeyCapabilityDetector({
        isSecureContext: true,
        PublicKeyCredential: {
          isUserVerifyingPlatformAuthenticatorAvailable: async () => false,
        },
      }).detect(),
    ).resolves.toEqual({
      supported: false,
      reason: 'platform_authenticator_unavailable',
    });

    await expect(
      createBrowserPasskeyCapabilityDetector({
        isSecureContext: true,
        PublicKeyCredential: {
          isUserVerifyingPlatformAuthenticatorAvailable: async () => {
            throw new Error('capability check failed');
          },
        },
      }).detect(),
    ).rejects.toThrow('capability check failed');
  });

  it('returns supported only when the platform authenticator is available', async () => {
    await expect(
      createBrowserPasskeyCapabilityDetector({
        isSecureContext: true,
        PublicKeyCredential: {
          isUserVerifyingPlatformAuthenticatorAvailable: async () => true,
        },
      }).detect(),
    ).resolves.toEqual({ supported: true });
  });
});
