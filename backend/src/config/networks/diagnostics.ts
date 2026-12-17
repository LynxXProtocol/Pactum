import type { NetworkManifest } from './types';

/**
 * Redaction helpers for manifest diagnostics (PACT-018).
 *
 * Rule: diagnostics may name environment variables and show public resources
 * (mode, passphrase, public contract ID, asset identifiers), but must never
 * include secrets, credentials, URL userinfo, URL query strings, or fragment
 * values. All URL rendering goes through `redactUrl`.
 */

const SENSITIVE_ENV_NAME = /(SECRET|PRIVATE|TOKEN|PASSWORD|PASSWD|SEED|CREDENTIAL|AUTH|KEY)/i;

/**
 * Returns a URL with userinfo, query, and fragment stripped. Invalid URLs are
 * replaced with a fixed marker so raw input is never echoed.
 */
export function redactUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    url.username = '';
    url.password = '';
    url.search = '';
    url.hash = '';
    return url.toString().replace(/\/$/, '');
  } catch {
    return '<invalid-url>';
  }
}

/**
 * Lists the names (never the values) of environment variables that participate
 * in network configuration. Sensitive names are marked as redacted.
 */
export function listConfigurationEnvNames(env: NodeJS.ProcessEnv): string[] {
  const names = Object.keys(env)
    .filter((name) =>
      /^(SOROBAN_|STELLAR_|PACTUM_|REGISTRY_CONTRACT_ID$|HORIZON_|ORACLE_|API_|PORT$|METRICS_PORT$)/.test(
        name,
      ),
    )
    .sort();
  return names.map((name) => (SENSITIVE_ENV_NAME.test(name) ? `${name} (redacted)` : name));
}

/** Public, redacted diagnostic view of a validated manifest. */
export interface RedactedManifestDiagnostics {
  mode: NetworkManifest['mode'];
  networkPassphrase: string;
  rpcUrl: string | null;
  contractId: string;
  apiId: string;
  apiBaseUrl: string | null;
  assets: string[];
  providers: string[];
  configuredEnv: string[];
}

export function toRedactedDiagnostics(
  manifest: NetworkManifest,
  env: NodeJS.ProcessEnv = process.env,
): RedactedManifestDiagnostics {
  return {
    mode: manifest.mode,
    networkPassphrase: manifest.networkPassphrase,
    rpcUrl: redactUrl(manifest.rpcUrl),
    contractId: manifest.contractId,
    apiId: manifest.apiId,
    apiBaseUrl: redactUrl(manifest.apiBaseUrl),
    assets: manifest.assets.map((asset) => asset.raw),
    providers: [...manifest.providers],
    configuredEnv: listConfigurationEnvNames(env),
  };
}

/** Stable, human-readable JSON block safe to print at startup and in failures. */
export function formatRedactedManifest(
  manifest: NetworkManifest,
  env: NodeJS.ProcessEnv = process.env,
): string {
  return JSON.stringify(toRedactedDiagnostics(manifest, env), null, 2);
}
