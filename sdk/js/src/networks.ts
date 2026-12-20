import { Networks, StrKey } from '@stellar/stellar-sdk';
import localManifest from '../../../config/networks/local.json';
import futurenetManifest from '../../../config/networks/futurenet.json';
import testnetManifest from '../../../config/networks/testnet.json';
import mainnetManifest from '../../../config/networks/mainnet.json';
import type { Network } from './types.js';

export type ManifestNetwork = 'local' | 'futurenet' | 'testnet' | 'mainnet';

export interface ArtifactReviewMetadata {
  status: string;
  signedOff: boolean;
  reviewedBy: string | null;
  reviewedAt: string | null;
  evidence?: string | null;
  notes?: string | null;
}

export interface ContractManifestEntry {
  contractId: string | null;
  crate: string;
  crateVersion: string;
  codeHash: string | null;
  abiVersion: string;
  abiHash: string;
  abiManifest: string;
  storageSchemaVersion: number | null;
  artifactReview: ArtifactReviewMetadata;
}

export interface NetworkDeploymentManifest {
  schemaVersion: number;
  environment: string;
  network: string;
  networkPassphrase: string;
  networkFingerprint: string;
  rpcUrl: string;
  contracts: Record<string, ContractManifestEntry>;
  compatibility: {
    requiresPact045: string;
    requiresPact051: string;
    mainnetPolicy: string;
  };
}

export interface ResolvedContractDeployment {
  environment: string;
  network: string;
  networkPassphrase: string;
  networkFingerprint: string;
  rpcUrl: string;
  contract: string;
  contractId: string;
  source: 'manifest' | 'override';
  manifestVerified: boolean;
  crate: string;
  crateVersion: string | null;
  codeHash: string | null;
  abiVersion: string | null;
  abiHash: string | null;
  storageSchemaVersion: number | null;
  artifactReview: {
    status: string;
    signedOff: boolean;
    reviewedBy: string | null;
    reviewedAt: string | null;
  };
}

export interface ResolveDeploymentOptions {
  overrideContractId?: string;
  expectedAbiVersion?: string;
  expectedCodeHash?: string;
  requireSignedOff?: boolean;
}

/** Pinned per-environment deployment and ABI manifests from `config/networks/`. */
export const DEPLOYMENT_MANIFESTS: Readonly<Record<ManifestNetwork, NetworkDeploymentManifest>> =
  Object.freeze({
    local: localManifest as NetworkDeploymentManifest,
    futurenet: futurenetManifest as NetworkDeploymentManifest,
    testnet: testnetManifest as NetworkDeploymentManifest,
    mainnet: mainnetManifest as NetworkDeploymentManifest,
  });

const pinnedTestnetRegistryId = DEPLOYMENT_MANIFESTS.testnet.contracts.registry?.contractId;
if (!pinnedTestnetRegistryId || !StrKey.isValidContract(pinnedTestnetRegistryId)) {
  throw new Error('config/networks/testnet.json is missing a valid contracts.registry.contractId.');
}

/** Canonical Pactum registry contract address on testnet (derived from config/networks/testnet.json). */
export const DEFAULT_CONTRACT_ID: string = pinnedTestnetRegistryId;

interface NetworkPreset {
  rpcUrl: string;
  networkPassphrase: string;
}

const PRESETS: Record<Exclude<Network, 'custom'>, NetworkPreset> = {
  mainnet: {
    rpcUrl: DEPLOYMENT_MANIFESTS.mainnet.rpcUrl,
    networkPassphrase: Networks.PUBLIC,
  },
  testnet: {
    rpcUrl: DEPLOYMENT_MANIFESTS.testnet.rpcUrl,
    networkPassphrase: Networks.TESTNET,
  },
  futurenet: {
    rpcUrl: DEPLOYMENT_MANIFESTS.futurenet.rpcUrl,
    networkPassphrase: Networks.FUTURENET,
  },
};

export interface ResolvedNetwork {
  rpcUrl: string;
  networkPassphrase: string;
}

const ISO_DATE_OR_TIMESTAMP_REGEX =
  /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?Z)?$/;

function isValidIsoDateOrTimestamp(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const match = value.match(ISO_DATE_OR_TIMESTAMP_REGEX);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;

  const checkDate = new Date(Date.UTC(year, month - 1, day));
  if (
    checkDate.getUTCFullYear() !== year ||
    checkDate.getUTCMonth() !== month - 1 ||
    checkDate.getUTCDate() !== day
  ) {
    return false;
  }

  if (match[4] !== undefined) {
    const hour = Number(match[4]);
    const minute = Number(match[5]);
    const second = Number(match[6]);
    if (hour > 23 || minute > 59 || second > 59) return false;
  }

  return true;
}

function isArtifactReviewSignedOff(entry: ContractManifestEntry): boolean {
  const review = entry.artifactReview;
  return (
    review?.signedOff === true &&
    review?.status === 'approved' &&
    typeof entry.codeHash === 'string' &&
    /^sha256:[0-9a-f]{64}$/.test(entry.codeHash) &&
    typeof review.reviewedBy === 'string' &&
    review.reviewedBy.trim().length > 0 &&
    isValidIsoDateOrTimestamp(review.reviewedAt) &&
    typeof review.evidence === 'string' &&
    review.evidence.trim().length > 0
  );
}

/**
 * Resolves a pinned contract deployment from `config/networks/`.
 *
 * Security & provenance guarantees:
 * - Rejects invalid Soroban contract StrKeys (including checksum failures) for both pinned IDs and overrides.
 * - Fails closed on `mainnet` unless the manifest entry has a pinned `contractId`, a complete
 *   signed-off artifact review with verified `codeHash`, AND any `overrideContractId` matches that pin.
 * - On non-mainnet networks, an `overrideContractId` that differs from the pinned address (or when
 *   the manifest ID is `null`) cannot satisfy verification expectations (`requireSignedOff`,
 *   `expectedAbiVersion`, `expectedCodeHash`) and returns explicitly unverified provenance metadata.
 */
export function resolveDeployment(
  network: ManifestNetwork = 'testnet',
  contractName = 'registry',
  options: ResolveDeploymentOptions = {},
): ResolvedContractDeployment {
  const manifest = DEPLOYMENT_MANIFESTS[network];
  if (!manifest) {
    throw new Error(
      `PactumClient: unsupported manifest network '${String(network)}'. Expected one of: local, futurenet, testnet, mainnet.`,
    );
  }

  const entry = manifest.contracts[contractName];
  if (!entry) {
    throw new Error(
      `PactumClient: contract '${contractName}' is not declared in config/networks/${network}.json.`,
    );
  }

  if (entry.contractId !== null && !StrKey.isValidContract(entry.contractId)) {
    throw new Error(
      `PactumClient: pinned contract ID for '${contractName}' on '${network}' is not a valid checksummed Soroban contract StrKey.`,
    );
  }

  const hasOverride = options.overrideContractId !== undefined;
  if (hasOverride && !StrKey.isValidContract(options.overrideContractId!)) {
    throw new Error(
      `PactumClient: invalid contractId override for '${contractName}' on '${network}'. Expected a valid checksummed 56-character C... contract StrKey.`,
    );
  }

  const signedOff = isArtifactReviewSignedOff(entry);

  // Mainnet fails closed unless a signed-off pinned ID exists AND any override matches it.
  if (network === 'mainnet') {
    if (!entry.contractId || !signedOff) {
      throw new Error(
        `PactumClient: mainnet '${contractName}' contract ID is excluded until artifact review is signed off in config/networks/mainnet.json.`,
      );
    }
    if (hasOverride && options.overrideContractId !== entry.contractId) {
      throw new Error(
        `PactumClient: mainnet contractId override for '${contractName}' does not match the signed-off pinned contractId in config/networks/mainnet.json.`,
      );
    }
  }

  const overrideMatchesPin =
    hasOverride && entry.contractId !== null && options.overrideContractId === entry.contractId;
  const isUnverifiedOverride = hasOverride && !overrideMatchesPin;
  const hasExpectations = Boolean(
    options.requireSignedOff || options.expectedAbiVersion || options.expectedCodeHash,
  );

  // Never satisfy verification expectations using a manifest entry for a different address.
  if (isUnverifiedOverride) {
    if (hasExpectations) {
      throw new Error(
        `PactumClient: contractId override for '${contractName}' on '${network}' is not covered by the pinned manifest entry, so verification expectations cannot be satisfied.`,
      );
    }

    return {
      environment: manifest.environment,
      network: manifest.network,
      networkPassphrase: manifest.networkPassphrase,
      networkFingerprint: manifest.networkFingerprint,
      rpcUrl: manifest.rpcUrl,
      contract: contractName,
      contractId: options.overrideContractId!,
      source: 'override',
      manifestVerified: false,
      crate: entry.crate,
      crateVersion: null,
      codeHash: null,
      abiVersion: null,
      abiHash: null,
      storageSchemaVersion: null,
      artifactReview: {
        status: 'unverified',
        signedOff: false,
        reviewedBy: null,
        reviewedAt: null,
      },
    };
  }

  if (options.requireSignedOff && !signedOff) {
    throw new Error(
      `PactumClient: contract '${contractName}' on '${network}' requires a signed-off artifact review with a pinned codeHash.`,
    );
  }

  if (options.expectedAbiVersion && entry.abiVersion !== options.expectedAbiVersion) {
    throw new Error(
      `PactumClient: ABI version mismatch for '${contractName}' on '${network}' (expected ${options.expectedAbiVersion}, manifest ${entry.abiVersion}).`,
    );
  }

  if (options.expectedCodeHash && entry.codeHash !== options.expectedCodeHash) {
    throw new Error(
      `PactumClient: code hash mismatch for '${contractName}' on '${network}' (expected ${options.expectedCodeHash}, manifest ${entry.codeHash ?? 'null'}).`,
    );
  }

  const effectiveContractId = options.overrideContractId ?? entry.contractId;
  if (!effectiveContractId) {
    throw new Error(
      `PactumClient: No '${contractName}' contract ID is pinned for '${network}' in config/networks/${network}.json. Pass 'contractId' explicitly to override.`,
    );
  }

  return {
    environment: manifest.environment,
    network: manifest.network,
    networkPassphrase: manifest.networkPassphrase,
    networkFingerprint: manifest.networkFingerprint,
    rpcUrl: manifest.rpcUrl,
    contract: contractName,
    contractId: effectiveContractId,
    source: 'manifest',
    manifestVerified: signedOff,
    crate: entry.crate,
    crateVersion: entry.crateVersion,
    codeHash: entry.codeHash,
    abiVersion: entry.abiVersion,
    abiHash: entry.abiHash,
    storageSchemaVersion: entry.storageSchemaVersion,
    artifactReview: {
      status: entry.artifactReview.status,
      signedOff: entry.artifactReview.signedOff,
      reviewedBy: entry.artifactReview.reviewedBy,
      reviewedAt: entry.artifactReview.reviewedAt,
    },
  };
}

/**
 * Resolves the RPC URL and network passphrase from user-supplied config.
 * Explicit values always override preset defaults.
 * Defaults to 'testnet' if network is not explicitly provided.
 */
export function resolveNetwork(
  network: Network = 'testnet',
  rpcUrl?: string,
  networkPassphrase?: string,
): ResolvedNetwork {
  const targetNetwork = network || 'testnet';
  if (targetNetwork === 'custom') {
    if (!rpcUrl || !networkPassphrase) {
      throw new Error(
        "PactumClient: 'rpcUrl' and 'networkPassphrase' are required when network is 'custom'.",
      );
    }
    return { rpcUrl, networkPassphrase };
  }

  const preset = PRESETS[targetNetwork] || PRESETS.testnet;
  return {
    rpcUrl: rpcUrl ?? preset.rpcUrl,
    networkPassphrase: networkPassphrase ?? preset.networkPassphrase,
  };
}
