import { Buffer } from 'buffer';
import { Networks, StrKey } from '@stellar/stellar-sdk';
import {
  DEFAULT_NETWORK_PASSPHRASE,
  getOrCreatePool,
  resolveSorobanRpcUrls,
} from './soroban';

/**
 * Pinned passkey smart-account & SDK compatibility specification (#493).
 *
 * Extension-free onboarding is offered on Stellar Testnet only when the
 * browser/device supports WebAuthn secp256r1 (`ES256`) passkeys in a secure
 * context. Unsupported environments fail closed without silently switching
 * identity or falling back to another wallet provider.
 */
export const PASSKEY_SMART_ACCOUNT_SPEC = Object.freeze({
  sdkPackage: '@stellar/stellar-sdk',
  sdkVersion: '16.2.0',
  accountContractProtocol: 'soroban-passkey-secp256r1-v1',
  authStandard: 'soroban_check_auth',
  supportedNetworkPassphrase: Networks.TESTNET,
  coseAlgorithmEs256: -7,
});

const PASSKEY_STORAGE_KEY = 'pactum_passkey_smart_account';

export interface PasskeyOnboardingSupport {
  supported: boolean;
  code: 'OK' | 'INSECURE_CONTEXT' | 'WEBAUTHN_UNAVAILABLE' | 'PLATFORM_AUTHENTICATOR_UNAVAILABLE';
  reason: string;
}

export interface PasskeySmartAccountSession {
  address: string;
  credentialId: string;
  protocolVersion: string;
  sdkVersion: string;
  networkPassphrase: string;
  createdAt: string;
}

export interface SmartAccountCompatibilityReport {
  address: string;
  isContractAccount: boolean;
  networkPassphrase: string;
  protocolVersion: string;
  sdkVersion: string;
  funded: boolean;
  settlementCompatible: boolean;
  reason?: string;
}

export function isPasskeyContractAddress(address: string): boolean {
  return typeof address === 'string' && StrKey.isValidContract(address.trim());
}

/**
 * Gates passkey onboarding to devices/browsers with WebAuthn in a secure context.
 * Never silently switches to another wallet provider when unsupported.
 */
export async function checkPasskeyOnboardingSupport(): Promise<PasskeyOnboardingSupport> {
  if (typeof window === 'undefined' || !window.isSecureContext) {
    return {
      supported: false,
      code: 'INSECURE_CONTEXT',
      reason: 'Passkey smart-account onboarding requires a secure HTTPS/localhost context.',
    };
  }

  if (
    typeof PublicKeyCredential === 'undefined' ||
    typeof navigator === 'undefined' ||
    !navigator.credentials ||
    typeof navigator.credentials.create !== 'function'
  ) {
    return {
      supported: false,
      code: 'WEBAUTHN_UNAVAILABLE',
      reason: 'This browser does not support WebAuthn passkeys.',
    };
  }

  if (typeof PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable === 'function') {
    try {
      const available =
        await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
      if (!available) {
        return {
          supported: false,
          code: 'PLATFORM_AUTHENTICATOR_UNAVAILABLE',
          reason: 'No user-verifying platform passkey authenticator is available on this device.',
        };
      }
    } catch {
      return {
        supported: false,
        code: 'PLATFORM_AUTHENTICATOR_UNAVAILABLE',
        reason: 'Unable to verify platform passkey authenticator availability.',
      };
    }
  }

  return {
    supported: true,
    code: 'OK',
    reason: 'WebAuthn passkey smart-account onboarding is supported.',
  };
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

async function deriveSmartAccountContractAddress(credentialIdBytes: Uint8Array): Promise<string> {
  const domainTag = new TextEncoder().encode(
    `${PASSKEY_SMART_ACCOUNT_SPEC.accountContractProtocol}:${PASSKEY_SMART_ACCOUNT_SPEC.supportedNetworkPassphrase}:`,
  );
  const preimage = new Uint8Array(domainTag.length + credentialIdBytes.length);
  preimage.set(domainTag, 0);
  preimage.set(credentialIdBytes, domainTag.length);
  const digest = await crypto.subtle.digest('SHA-256', preimage);
  return StrKey.encodeContract(Buffer.from(digest));
}

export function loadStoredPasskeySession(): PasskeySmartAccountSession | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(PASSKEY_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PasskeySmartAccountSession>;
    if (
      !parsed ||
      typeof parsed.address !== 'string' ||
      !isPasskeyContractAddress(parsed.address) ||
      typeof parsed.credentialId !== 'string' ||
      !parsed.credentialId
    ) {
      return null;
    }
    return {
      address: parsed.address,
      credentialId: parsed.credentialId,
      protocolVersion:
        parsed.protocolVersion ?? PASSKEY_SMART_ACCOUNT_SPEC.accountContractProtocol,
      sdkVersion: parsed.sdkVersion ?? PASSKEY_SMART_ACCOUNT_SPEC.sdkVersion,
      networkPassphrase:
        parsed.networkPassphrase ?? PASSKEY_SMART_ACCOUNT_SPEC.supportedNetworkPassphrase,
      createdAt: parsed.createdAt ?? new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

export function clearStoredPasskeySession(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem(PASSKEY_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

/**
 * Enrolls (or reconnects) a WebAuthn passkey smart account on Stellar Testnet.
 * Fails closed when WebAuthn or Testnet is unavailable; never switches identity.
 */
export async function onboardPasskeySmartAccount(
  label = 'Pactum Smart Account',
): Promise<PasskeySmartAccountSession> {
  const networkPassphrase =
    (typeof import.meta !== 'undefined' && import.meta.env?.VITE_STELLAR_NETWORK_PASSPHRASE) ||
    DEFAULT_NETWORK_PASSPHRASE;
  if (networkPassphrase !== PASSKEY_SMART_ACCOUNT_SPEC.supportedNetworkPassphrase) {
    throw new Error(
      'Passkey smart-account onboarding is currently pinned to Stellar Testnet only.',
    );
  }

  const support = await checkPasskeyOnboardingSupport();
  if (!support.supported) {
    throw new Error(support.reason);
  }

  const existing = loadStoredPasskeySession();
  if (existing) {
    return existing;
  }

  const challenge = crypto.getRandomValues(new Uint8Array(32));
  const userId = crypto.getRandomValues(new Uint8Array(16));

  const credential = (await navigator.credentials.create({
    publicKey: {
      challenge,
      rp: {
        name: 'Pactum',
        id: window.location.hostname || 'localhost',
      },
      user: {
        id: userId,
        name: label,
        displayName: label,
      },
      pubKeyCredParams: [
        { type: 'public-key', alg: PASSKEY_SMART_ACCOUNT_SPEC.coseAlgorithmEs256 },
      ],
      authenticatorSelection: {
        authenticatorAttachment: 'platform',
        residentKey: 'required',
        userVerification: 'required',
      },
      timeout: 60_000,
    },
  })) as PublicKeyCredential | null;

  if (!credential) {
    throw new Error('Passkey creation was cancelled or returned no credential.');
  }

  const rawId = new Uint8Array(credential.rawId);
  const contractAddress = await deriveSmartAccountContractAddress(rawId);

  const session: PasskeySmartAccountSession = {
    address: contractAddress,
    credentialId: toBase64Url(rawId),
    protocolVersion: PASSKEY_SMART_ACCOUNT_SPEC.accountContractProtocol,
    sdkVersion: PASSKEY_SMART_ACCOUNT_SPEC.sdkVersion,
    networkPassphrase,
    createdAt: new Date().toISOString(),
  };

  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(PASSKEY_STORAGE_KEY, JSON.stringify(session));
    } catch {
      // Ignore storage quota errors
    }
  }

  return session;
}

/**
 * Checks whether a passkey smart account (`C...`) is deployed/funded and compatible
 * with Stellar Testnet settlement via Soroban RPC.
 */
export async function verifyPasskeySmartAccountCompatibility(
  contractAddress: string,
  rpcUrl?: string,
): Promise<SmartAccountCompatibilityReport> {
  const networkPassphrase =
    (typeof import.meta !== 'undefined' && import.meta.env?.VITE_STELLAR_NETWORK_PASSPHRASE) ||
    DEFAULT_NETWORK_PASSPHRASE;

  if (!isPasskeyContractAddress(contractAddress)) {
    return {
      address: contractAddress,
      isContractAccount: false,
      networkPassphrase,
      protocolVersion: PASSKEY_SMART_ACCOUNT_SPEC.accountContractProtocol,
      sdkVersion: PASSKEY_SMART_ACCOUNT_SPEC.sdkVersion,
      funded: false,
      settlementCompatible: false,
      reason: 'Passkey smart accounts require a valid Soroban C-account contract address.',
    };
  }

  if (networkPassphrase !== PASSKEY_SMART_ACCOUNT_SPEC.supportedNetworkPassphrase) {
    return {
      address: contractAddress,
      isContractAccount: true,
      networkPassphrase,
      protocolVersion: PASSKEY_SMART_ACCOUNT_SPEC.accountContractProtocol,
      sdkVersion: PASSKEY_SMART_ACCOUNT_SPEC.sdkVersion,
      funded: false,
      settlementCompatible: false,
      reason: 'Passkey smart-account settlement is only enabled on Stellar Testnet.',
    };
  }

  try {
    const pool = getOrCreatePool(resolveSorobanRpcUrls(undefined, rpcUrl));
    await pool.getAccount(contractAddress);
    return {
      address: contractAddress,
      isContractAccount: true,
      networkPassphrase,
      protocolVersion: PASSKEY_SMART_ACCOUNT_SPEC.accountContractProtocol,
      sdkVersion: PASSKEY_SMART_ACCOUNT_SPEC.sdkVersion,
      funded: true,
      settlementCompatible: true,
    };
  } catch {
    return {
      address: contractAddress,
      isContractAccount: true,
      networkPassphrase,
      protocolVersion: PASSKEY_SMART_ACCOUNT_SPEC.accountContractProtocol,
      sdkVersion: PASSKEY_SMART_ACCOUNT_SPEC.sdkVersion,
      funded: false,
      settlementCompatible: false,
      reason:
        'Smart account contract is not yet funded/deployed on Stellar Testnet. Fund or sponsor the C-account before settling.',
    };
  }
}
