import type { NetworkMode, NetworkPreset } from './types';

/**
 * Canonical registry deployment on Stellar Testnet. Kept in sync with
 * `sdk/js/src/networks.ts` and README.md.
 */
export const TESTNET_CANONICAL_CONTRACT_ID =
  'CBADTVTJ6IN332HIKZ7LWUYMYTLPZYCEBV3X2HS47VHR5UDBHQ3GAA7E';

export const TESTNET_NETWORK_PASSPHRASE = 'Test SDF Network ; September 2015';
export const MAINNET_NETWORK_PASSPHRASE = 'Public Global Stellar Network ; September 2015';
export const LOCAL_NETWORK_PASSPHRASE = 'Standalone Network ; February 2017';

/**
 * Public Stellar asset issuers per network. These are public on-chain
 * addresses, not credentials.
 */
export const TESTNET_USDC_ISSUER = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
export const MAINNET_USDC_ISSUER = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';

export const NETWORK_PRESETS: Record<NetworkMode, NetworkPreset> = {
  testnet: {
    mode: 'testnet',
    networkPassphrase: TESTNET_NETWORK_PASSPHRASE,
    defaultRpcUrl: 'https://soroban-testnet.stellar.org:443',
    allowedRpcHosts: ['soroban-testnet.stellar.org', 'rpc-testnet.stellar.org'],
    allowedAssets: ['native', `USDC:${TESTNET_USDC_ISSUER}`],
  },
  mainnet: {
    mode: 'mainnet',
    networkPassphrase: MAINNET_NETWORK_PASSPHRASE,
    defaultRpcUrl: 'https://mainnet.sorobanrpc.com',
    allowedRpcHosts: ['mainnet.sorobanrpc.com', 'soroban-mainnet.stellar.org'],
    allowedAssets: ['native', `USDC:${MAINNET_USDC_ISSUER}`],
  },
  local: {
    mode: 'local',
    networkPassphrase: LOCAL_NETWORK_PASSPHRASE,
    defaultRpcUrl: 'http://localhost:8000/soroban/rpc',
    // Local sandboxes can use any host (compose service name, localhost, etc.).
    allowedRpcHosts: [],
    allowedAssets: ['native'],
  },
};

/** Provider identifiers known to the runtime. Unknown identifiers fail closed. */
export const KNOWN_PROVIDERS = [
  'soroban-rpc',
  'horizon',
  'oracle',
  'discord',
  'slack',
] as const;

export const DEFAULT_API_ID = 'pactum-api';
export const DEFAULTS = {
  apiId: DEFAULT_API_ID,
  port: 3000,
  providers: ['soroban-rpc'],
  assets: ['native'],
} as const;

/** Map a passphrase back to its mode, used for compatibility when no explicit mode is set. */
export function inferModeFromPassphrase(passphrase: string | undefined): NetworkMode | undefined {
  if (!passphrase) return undefined;
  for (const preset of Object.values(NETWORK_PRESETS)) {
    if (preset.networkPassphrase === passphrase) return preset.mode;
  }
  return undefined;
}
