/**
 * Explicit wallet capability boundary.
 *
 * Pactum supports several signer shapes (browser extension, web wallet,
 * hardware wallet, embedded social key). They do not all support the same
 * signing methods. This module is the single source of truth for what each
 * provider can do, what environment it needs, and which explicit fallback
 * choices a user has when a method is unsupported.
 *
 * It never switches providers or signer identity automatically. A fallback is
 * always a user-visible choice that requires reconnecting.
 */

export type WalletProviderId = 'freighter' | 'albedo' | 'ledger' | 'web3auth' | 'passkey';

export type WalletMethod = 'transaction' | 'authEntry' | 'message';

export type WalletCapabilities = Readonly<Record<WalletMethod, boolean>>;

export interface WalletEnvironment {
  /** True on phone/tablet browsers where desktop extensions are unavailable. */
  readonly isMobile: boolean;
  readonly hasWebUSB: boolean;
  readonly hasWebBluetooth: boolean;
  readonly hasFreighterExtension: boolean;
  readonly socialLoginConfigured: boolean;
  readonly hasPasskeySupport?: boolean;
}

export interface WalletProviderInfo {
  readonly id: WalletProviderId;
  readonly label: string;
  readonly kind: 'extension' | 'web' | 'hardware' | 'embedded';
  readonly capabilities: WalletCapabilities;
  readonly unavailableMessage: string;
}

export type WalletMethodExplanationCode =
  | 'OK'
  | 'UNSUPPORTED_PROVIDER'
  | 'UNSUPPORTED_METHOD'
  | 'PROVIDER_UNAVAILABLE';

export interface WalletMethodExplanation {
  readonly provider: WalletProviderId;
  readonly method: WalletMethod;
  readonly supported: boolean;
  readonly code: WalletMethodExplanationCode;
  readonly message: string;
  /** Other providers that support this method in the current environment. */
  readonly fallbacks: readonly WalletProviderId[];
  /** Concrete next steps. Never a dead end. */
  readonly actions: readonly string[];
}

export const DEFAULT_WALLET_ENVIRONMENT: WalletEnvironment = Object.freeze({
  isMobile: false,
  hasWebUSB: false,
  hasWebBluetooth: false,
  hasFreighterExtension: false,
  socialLoginConfigured: false,
});

export const WALLET_PROVIDERS: Readonly<Record<WalletProviderId, WalletProviderInfo>> = Object.freeze({
  freighter: Object.freeze({
    id: 'freighter',
    label: 'Freighter',
    kind: 'extension',
    capabilities: Object.freeze({ transaction: true, authEntry: true, message: true }),
    unavailableMessage:
      'Freighter is a desktop browser extension. Open Pactum in a desktop browser and install Freighter, or choose Albedo / social login on mobile.',
  }),
  albedo: Object.freeze({
    id: 'albedo',
    label: 'Albedo',
    kind: 'web',
    capabilities: Object.freeze({ transaction: true, authEntry: false, message: true }),
    unavailableMessage: 'Albedo is a web wallet and needs a browser window with pop-ups enabled.',
  }),
  ledger: Object.freeze({
    id: 'ledger',
    label: 'Ledger',
    kind: 'hardware',
    capabilities: Object.freeze({ transaction: true, authEntry: false, message: false }),
    unavailableMessage:
      'Ledger needs WebUSB or WebBluetooth in this browser. On phones without Bluetooth access, use Albedo or social login instead.',
  }),
  web3auth: Object.freeze({
    id: 'web3auth',
    label: 'Social login',
    kind: 'embedded',
    capabilities: Object.freeze({ transaction: true, authEntry: false, message: false }),
    unavailableMessage:
      'Social login is not configured for this deployment. Set VITE_WEB3AUTH_CLIENT_ID or choose another wallet.',
  }),
  passkey: Object.freeze({
    id: 'passkey',
    label: 'Passkey Smart Account',
    kind: 'embedded',
    capabilities: Object.freeze({ transaction: false, authEntry: false, message: false }),
    unavailableMessage:
      'Passkey smart-account onboarding requires a secure context with a WebAuthn platform authenticator on Stellar Testnet.',
  }),
});

export const WALLET_PROVIDER_IDS: readonly WalletProviderId[] = Object.freeze([
  'freighter',
  'albedo',
  'ledger',
  'web3auth',
  'passkey',
]);

export function isWalletProviderId(value: unknown): value is WalletProviderId {
  return (
    value === 'freighter' ||
    value === 'albedo' ||
    value === 'ledger' ||
    value === 'web3auth' ||
    value === 'passkey'
  );
}

export function getWalletCapabilities(provider: WalletProviderId): WalletCapabilities {
  const info = WALLET_PROVIDERS[provider];
  if (!info) {
    return Object.freeze({ transaction: false, authEntry: false, message: false });
  }
  return info.capabilities;
}

export function isProviderAvailableInEnvironment(
  provider: WalletProviderId,
  environment: WalletEnvironment = DEFAULT_WALLET_ENVIRONMENT,
): boolean {
  switch (provider) {
    case 'freighter':
      return !environment.isMobile && environment.hasFreighterExtension;
    case 'albedo':
      return true;
    case 'ledger':
      return environment.hasWebUSB || environment.hasWebBluetooth;
    case 'web3auth':
      return environment.socialLoginConfigured;
    case 'passkey':
      return Boolean(environment.hasPasskeySupport);
  }
}

export function getSigningFallbacks(
  provider: WalletProviderId,
  method: WalletMethod,
  environment: WalletEnvironment = DEFAULT_WALLET_ENVIRONMENT,
): WalletProviderId[] {
  return WALLET_PROVIDER_IDS.filter(
    (candidate) =>
      candidate !== provider &&
      WALLET_PROVIDERS[candidate].capabilities[method] &&
      isProviderAvailableInEnvironment(candidate, environment),
  );
}

function fallbackLabels(fallbacks: readonly WalletProviderId[]): string {
  return fallbacks.map((id) => WALLET_PROVIDERS[id].label).join(' or ');
}

/**
 * Explains whether a provider can sign a method and gives concrete next steps
 * when it cannot. UI and error paths use this instead of leaving a dead end.
 */
export function explainWalletMethod(
  provider: WalletProviderId,
  method: WalletMethod,
  environment: WalletEnvironment = DEFAULT_WALLET_ENVIRONMENT,
): WalletMethodExplanation {
  const info = WALLET_PROVIDERS[provider];
  if (!info) {
    return {
      provider,
      method,
      supported: false,
      code: 'UNSUPPORTED_PROVIDER',
      message: `Wallet provider "${String(provider)}" is not supported by Pactum.`,
      fallbacks: [],
      actions: [
        'Reconnect with Freighter, Albedo, Ledger, or social login.',
        'Pactum never switches signer identity without an explicit reconnect.',
      ],
    };
  }

  const fallbacks = getSigningFallbacks(provider, method, environment);
  const fallbackText = fallbackLabels(fallbacks);
  const capabilitySupported = info.capabilities[method];

  if (!capabilitySupported) {
    const actions: string[] = [];
    if (fallbacks.length > 0) {
      actions.push(`Reconnect explicitly with ${fallbackText} to sign ${method} requests.`);
    } else {
      actions.push(
        method === 'authEntry'
          ? 'Open Pactum in a desktop browser with Freighter to sign Soroban authorization entries; this provider cannot sign them in the current environment.'
          : `No connected provider supports ${method} signing in this environment. Open Pactum in a desktop browser with Freighter, or reconnect with Albedo for message signing.`,
      );
    }
    actions.push('Pactum never switches signer identity automatically.');
    return {
      provider,
      method,
      supported: false,
      code: 'UNSUPPORTED_METHOD',
      message: `${info.label} cannot sign ${method} requests in Pactum.`,
      fallbacks,
      actions,
    };
  }

  if (!isProviderAvailableInEnvironment(provider, environment)) {
    const actions: string[] = [info.unavailableMessage];
    if (fallbacks.length > 0) {
      actions.push(`Or reconnect explicitly with ${fallbackText}.`);
    }
    actions.push('Pactum never switches signer identity automatically.');
    return {
      provider,
      method,
      supported: false,
      code: 'PROVIDER_UNAVAILABLE',
      message: `${info.label} is not available in this environment for ${method} signing.`,
      fallbacks,
      actions,
    };
  }

  return {
    provider,
    method,
    supported: true,
    code: 'OK',
    message: `${info.label} can sign ${method} requests in this environment.`,
    fallbacks,
    actions: [],
  };
}

interface NavigatorLike {
  readonly usb?: unknown;
  readonly bluetooth?: unknown;
  readonly userAgent?: string;
  readonly maxTouchPoints?: number;
}

interface WindowLike {
  readonly freighter?: unknown;
}

/**
 * Best-effort browser environment detection. Callers may override any field
 * (for example, social-login configuration comes from the app's env vars).
 */
export function detectWalletEnvironment(
  overrides: Partial<WalletEnvironment> = {},
): WalletEnvironment {
  const scope = globalThis as { navigator?: NavigatorLike; window?: WindowLike };
  const navigatorLike = scope.navigator;
  const userAgent = navigatorLike?.userAgent ?? '';
  const touchMac = /Macintosh/i.test(userAgent) && (navigatorLike?.maxTouchPoints ?? 0) > 1;
  const isMobile = /Android|iPhone|iPad|iPod|Mobile/i.test(userAgent) || touchMac;

  return {
    isMobile: overrides.isMobile ?? isMobile,
    hasWebUSB: overrides.hasWebUSB ?? Boolean(navigatorLike?.usb),
    hasWebBluetooth: overrides.hasWebBluetooth ?? Boolean(navigatorLike?.bluetooth),
    hasFreighterExtension:
      overrides.hasFreighterExtension ?? Boolean(scope.window?.freighter),
    socialLoginConfigured: overrides.socialLoginConfigured ?? false,
  };
}
