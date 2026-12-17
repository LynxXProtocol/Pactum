import { redactUrl } from './diagnostics';
import {
  DEFAULTS,
  KNOWN_PROVIDERS,
  NETWORK_PRESETS,
  TESTNET_CANONICAL_CONTRACT_ID,
  inferModeFromPassphrase,
} from './manifests';
import type {
  AssetIdentifier,
  LoadNetworkManifestOptions,
  NetworkManifest,
  NetworkMode,
  ValidationIssue,
} from './types';

const CONTRACT_ID_PATTERN = /^C[A-Z2-7]{55}$/;
const ACCOUNT_ID_PATTERN = /^G[A-Z2-7]{55}$/;
const API_ID_PATTERN = /^[a-z][a-z0-9-]{2,62}$/;
const PROVIDER_ID_PATTERN = /^[a-z][a-z0-9-]{1,31}$/;

/** Error thrown when the environment manifest fails validation. Contains no secrets. */
export class EnvironmentManifestError extends Error {
  readonly code = 'ENVIRONMENT_MANIFEST_INVALID';

  constructor(readonly issues: ValidationIssue[]) {
    super(
      `Invalid environment manifest: ${issues.map((issue) => `${issue.code}:${issue.field}`).join(', ')}`,
    );
    this.name = 'EnvironmentManifestError';
  }
}

function issue(issues: ValidationIssue[], code: string, field: string, message: string): void {
  issues.push({ code, field, message });
}

function trimmed(value: string | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  const result = value.trim();
  return result.length > 0 ? result : undefined;
}

function parseUrl(value: string): URL | null {
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url;
  } catch {
    return null;
  }
}

/** Parse and validate an asset identifier: `native` or `CODE:ISSUER`. */
export function parseAssetIdentifier(value: string): AssetIdentifier | null {
  const raw = value.trim();
  if (raw.toLowerCase() === 'native') {
    return { raw: 'native', code: 'XLM', issuer: null };
  }
  const separator = raw.indexOf(':');
  if (separator <= 0 || separator !== raw.lastIndexOf(':')) return null;
  const code = raw.slice(0, separator);
  const issuer = raw.slice(separator + 1);
  if (!/^[A-Za-z0-9]{1,12}$/.test(code)) return null;
  if (!ACCOUNT_ID_PATTERN.test(issuer)) return null;
  return {
    raw: `${code.toUpperCase()}:${issuer}`,
    code: code.toUpperCase(),
    issuer,
  };
}

/** Validate a provider identifier against the known provider registry. */
export function isValidProviderIdentifier(value: string): boolean {
  const id = value.trim();
  if (!PROVIDER_ID_PATTERN.test(id)) return false;
  return (KNOWN_PROVIDERS as readonly string[]).includes(id);
}

/** True when any network/service identifier is configured. */
export function hasNetworkConfiguration(env: NodeJS.ProcessEnv = process.env): boolean {
  const keys = [
    'SOROBAN_RPC_URL',
    'SOROBAN_NETWORK_PASSPHRASE',
    'SOROBAN_CONTRACT_ID',
    'REGISTRY_CONTRACT_ID',
    'PACTUM_NETWORK',
    'STELLAR_NETWORK',
    'PACTUM_ASSET_IDENTIFIERS',
    'PACTUM_PROVIDERS',
    'PACTUM_API_ID',
    'PACTUM_API_BASE_URL',
    'REQUIRE_NETWORK_MANIFEST',
  ];
  return keys.some((key) => trimmed(env[key]) !== undefined);
}

/**
 * Validates the environment and returns a manifest, or throws
 * `EnvironmentManifestError` listing every issue. Validation is fail-closed:
 * missing variables, mismatched passphrase/RPC/contract/asset settings, and
 * unknown provider identifiers all produce an error.
 */
export function loadNetworkManifest(options: LoadNetworkManifestOptions = {}): NetworkManifest {
  const env = options.env ?? process.env;
  const issues: ValidationIssue[] = [];

  // ── Mode selection ────────────────────────────────────────────────────────
  const rawPassphrase = trimmed(env.SOROBAN_NETWORK_PASSPHRASE);
  const rawMode = (trimmed(env.PACTUM_NETWORK) ?? trimmed(env.STELLAR_NETWORK))?.toLowerCase();
  let mode: NetworkMode | undefined;

  if (rawMode !== undefined) {
    if (rawMode === 'testnet' || rawMode === 'mainnet' || rawMode === 'local') {
      mode = rawMode;
    } else {
      issue(
        issues,
        'unknown_network_mode',
        'PACTUM_NETWORK',
        "must be one of 'testnet', 'mainnet', or 'local'",
      );
    }
  } else {
    const inferred = inferModeFromPassphrase(rawPassphrase);
    if (inferred) {
      mode = inferred;
    } else if (rawPassphrase) {
      issue(
        issues,
        'unknown_network_mode',
        'PACTUM_NETWORK',
        'must be set explicitly when SOROBAN_NETWORK_PASSPHRASE is not a known Pactum network passphrase',
      );
    } else {
      issue(
        issues,
        'missing_variable',
        'PACTUM_NETWORK',
        "is required ('testnet' or 'mainnet'; 'local' for the e2e sandbox)",
      );
    }
  }

  // ── Network passphrase ────────────────────────────────────────────────────
  if (rawPassphrase === undefined) {
    issue(issues, 'missing_variable', 'SOROBAN_NETWORK_PASSPHRASE', 'is required');
  } else if (mode) {
    const expected = NETWORK_PRESETS[mode].networkPassphrase;
    if (rawPassphrase !== expected) {
      issue(
        issues,
        'network_passphrase_mismatch',
        'SOROBAN_NETWORK_PASSPHRASE',
        `does not match the ${mode} network passphrase`,
      );
    }
  }

  // ── RPC URL ───────────────────────────────────────────────────────────────
  const rawRpcUrl = trimmed(env.SOROBAN_RPC_URL);
  const allowCustomRpc =
    trimmed(env.PACTUM_ALLOW_CUSTOM_RPC) === 'true' || trimmed(env.PACTUM_ALLOW_CUSTOM_RPC) === '1';
  let rpcUrl: string | undefined;

  if (rawRpcUrl === undefined) {
    issue(issues, 'missing_variable', 'SOROBAN_RPC_URL', 'is required');
  } else {
    const parsed = parseUrl(rawRpcUrl);
    if (!parsed) {
      issue(
        issues,
        'invalid_identifier',
        'SOROBAN_RPC_URL',
        'must be an absolute http(s) URL without embedded credentials',
      );
    } else if (parsed.username || parsed.password) {
      issue(
        issues,
        'invalid_identifier',
        'SOROBAN_RPC_URL',
        'must not embed credentials; keep RPC credentials in a separate secret store',
      );
    } else {
      rpcUrl = rawRpcUrl;
      if (mode && !allowCustomRpc) {
        const host = parsed.hostname.toLowerCase();
        const preset = NETWORK_PRESETS[mode];
        const otherMode = (Object.keys(NETWORK_PRESETS) as NetworkMode[]).find(
          (candidate) =>
            candidate !== mode &&
            NETWORK_PRESETS[candidate].allowedRpcHosts.includes(host),
        );
        if (otherMode) {
          issue(
            issues,
            'rpc_network_mismatch',
            'SOROBAN_RPC_URL',
            `host '${redactUrl(rawRpcUrl)}' belongs to ${otherMode}, not ${mode}`,
          );
        } else if (mode !== 'local' && !preset.allowedRpcHosts.includes(host)) {
          issue(
            issues,
            'rpc_host_not_allowed',
            'SOROBAN_RPC_URL',
            `host is not a known ${mode} RPC host (set PACTUM_ALLOW_CUSTOM_RPC=true for a custom endpoint)`,
          );
        }
      }
    }
  }

  // ── Contract identifier ───────────────────────────────────────────────────
  const rawContract =
    trimmed(env.SOROBAN_CONTRACT_ID) ?? trimmed(env.REGISTRY_CONTRACT_ID);
  let contractId: string | undefined;

  if (rawContract === undefined) {
    issue(
      issues,
      'missing_variable',
      'SOROBAN_CONTRACT_ID',
      'is required (SOROBAN_CONTRACT_ID or REGISTRY_CONTRACT_ID)',
    );
  } else if (!CONTRACT_ID_PATTERN.test(rawContract)) {
    issue(
      issues,
      'invalid_identifier',
      'SOROBAN_CONTRACT_ID',
      'must be a 56-character Stellar contract address starting with C',
    );
  } else {
    contractId = rawContract;
    if (contractId === TESTNET_CANONICAL_CONTRACT_ID && mode !== undefined && mode !== 'testnet') {
      issue(
        issues,
        'contract_network_mismatch',
        'SOROBAN_CONTRACT_ID',
        `canonical testnet contract cannot be used in ${mode} mode`,
      );
    }
  }

  // ── API identifiers ───────────────────────────────────────────────────────
  const rawApiId = trimmed(env.PACTUM_API_ID);
  let apiId: string = DEFAULTS.apiId;
  if (rawApiId !== undefined) {
    if (!API_ID_PATTERN.test(rawApiId)) {
      issue(
        issues,
        'invalid_identifier',
        'PACTUM_API_ID',
        'must be 3-63 lowercase letters, digits, or hyphens, starting with a letter',
      );
    } else {
      apiId = rawApiId;
    }
  }

  const rawApiBaseUrl = trimmed(env.PACTUM_API_BASE_URL);
  let apiBaseUrl: string | null = null;
  if (rawApiBaseUrl !== undefined) {
    const parsed = parseUrl(rawApiBaseUrl);
    if (!parsed || parsed.username || parsed.password) {
      issue(
        issues,
        'invalid_identifier',
        'PACTUM_API_BASE_URL',
        'must be an absolute http(s) URL without embedded credentials',
      );
    } else {
      apiBaseUrl = rawApiBaseUrl;
    }
  }

  for (const portVar of ['PORT', 'METRICS_PORT'] as const) {
    const rawPort = trimmed(env[portVar]);
    if (rawPort === undefined) continue;
    if (!/^\d+$/.test(rawPort) || Number(rawPort) < 1 || Number(rawPort) > 65535) {
      issue(issues, 'invalid_identifier', portVar, 'must be an integer between 1 and 65535');
    }
  }

  // ── Assets ────────────────────────────────────────────────────────────────
  const rawAssets = env.PACTUM_ASSET_IDENTIFIERS;
  const assetInputs =
    rawAssets === undefined
      ? [...DEFAULTS.assets]
      : rawAssets
          .split(',')
          .map((entry) => entry.trim())
          .filter((entry) => entry.length > 0);
  const assets: AssetIdentifier[] = [];
  const seenAssets = new Set<string>();

  if (assetInputs.length === 0) {
    issue(
      issues,
      'invalid_identifier',
      'PACTUM_ASSET_IDENTIFIERS',
      'must contain at least one asset identifier',
    );
  }

  for (const raw of assetInputs) {
    const asset = parseAssetIdentifier(raw);
    if (!asset) {
      issue(
        issues,
        'invalid_identifier',
        'PACTUM_ASSET_IDENTIFIERS',
        `'${raw.slice(0, 32)}' is not 'native' or 'CODE:ISSUER' with a valid Stellar issuer`,
      );
      continue;
    }
    if (seenAssets.has(asset.raw)) continue;
    seenAssets.add(asset.raw);
    if (mode) {
      const allowed = NETWORK_PRESETS[mode].allowedAssets;
      if (!allowed.includes(asset.raw)) {
        issue(
          issues,
          'asset_network_mismatch',
          'PACTUM_ASSET_IDENTIFIERS',
          `asset '${asset.raw}' is not registered for ${mode}`,
        );
        continue;
      }
    }
    assets.push(asset);
  }

  // ── Providers ─────────────────────────────────────────────────────────────
  const rawProviders = env.PACTUM_PROVIDERS;
  const providerInputs =
    rawProviders === undefined
      ? [...DEFAULTS.providers]
      : rawProviders
          .split(',')
          .map((entry) => entry.trim())
          .filter((entry) => entry.length > 0);
  const providers: string[] = [];

  if (providerInputs.length === 0) {
    issue(
      issues,
      'invalid_identifier',
      'PACTUM_PROVIDERS',
      'must contain at least one provider identifier',
    );
  }

  for (const provider of providerInputs) {
    if (!PROVIDER_ID_PATTERN.test(provider) || !isValidProviderIdentifier(provider)) {
      issue(
        issues,
        'unknown_provider',
        'PACTUM_PROVIDERS',
        `'${provider.slice(0, 32)}' is not a known provider identifier`,
      );
      continue;
    }
    if (!providers.includes(provider)) providers.push(provider);
  }

  if (issues.length > 0 || !mode || !rpcUrl || !contractId || !rawPassphrase) {
    throw new EnvironmentManifestError(issues);
  }

  return {
    mode,
    networkPassphrase: rawPassphrase,
    rpcUrl,
    contractId,
    apiId,
    apiBaseUrl,
    assets,
    providers,
  };
}

/** Formats a thrown manifest error without echoing environment values. */
export function formatManifestError(error: unknown): string {
  if (error instanceof EnvironmentManifestError) {
    return JSON.stringify({ error: error.code, issues: error.issues }, null, 2);
  }
  return JSON.stringify({ error: 'ENVIRONMENT_MANIFEST_INVALID', issues: [] }, null, 2);
}
