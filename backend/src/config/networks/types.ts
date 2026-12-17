/**
 * Types for validated Pactum environment manifests (PACT-018 / issue #400).
 *
 * A manifest is the single, validated description of the chain/network and
 * service identifiers a process is allowed to run against. Consumers must load
 * it through `loadNetworkManifest` so wrong-network or incomplete settings fail
 * closed before any RPC call or write is attempted.
 */

/** Supported network modes. `local` covers the disposable Soroban sandbox used by e2e tests. */
export type NetworkMode = 'testnet' | 'mainnet' | 'local';

/** Parsed, validated asset identifier: `native` or `CODE:ISSUER`. */
export interface AssetIdentifier {
  raw: string;
  code: string;
  issuer: string | null;
}

/** Machine-readable validation failure. Never contains secret values. */
export interface ValidationIssue {
  code: string;
  field: string;
  message: string;
}

/** Validated environment manifest. */
export interface NetworkManifest {
  mode: NetworkMode;
  networkPassphrase: string;
  rpcUrl: string;
  contractId: string;
  apiId: string;
  apiBaseUrl: string | null;
  assets: AssetIdentifier[];
  providers: string[];
}

/** Options for `loadNetworkManifest`. */
export interface LoadNetworkManifestOptions {
  /** Environment object to read. Defaults to `process.env`. */
  env?: NodeJS.ProcessEnv;
}

/** Preset facts for a single network mode. */
export interface NetworkPreset {
  mode: NetworkMode;
  networkPassphrase: string;
  defaultRpcUrl: string;
  /** Hosts accepted for this mode unless a custom RPC override is set. */
  allowedRpcHosts: string[];
  /** Asset identifiers that belong to this network. */
  allowedAssets: string[];
}
