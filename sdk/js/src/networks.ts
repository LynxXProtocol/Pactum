import { Networks } from '@stellar/stellar-sdk';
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
  crate: string;
  crateVersion: string;
  codeHash: string | null;
  abiVersion: string;
  abiHash: string;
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
if (!pinnedTestnetRegistryId) {
  throw new Error('config/networks/testnet.json is missing contracts.registry.contractId.');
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

function isArtifactReviewSignedOff(entry: ContractManifestEntry): boolean {
  const review = entry.artifactReview;
  return (
    review?.signedOff === true &&
    review?.status === 'approved' &&
    typeof entry.codeHash === 'string' &&
    /^sha256:[0-9a-f]{64}$/.test(entry.codeHash) &&
    typeof review.reviewedBy === 'string' &&
    review.reviewedBy.trim().length > 0 &&
    typeof review.reviewedAt === 'string' &&
    review.reviewedAt.trim().length > 0 &&
    typeof review.evidence === 'string' &&
    review.evidence.trim().length > 0
  );
}

/**
 * Resolves a pinned contract deployment from `config/networks/`.
 * Fails closed if the requested network has no pinned ID (including mainnet
 * before artifact review sign-off), if ABI/code-hash expectations mismatch, or
 * if `requireSignedOff` is set on an unreviewed artifact.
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

  const signedOff = isArtifactReviewSignedOff(entry);
  if (network === 'mainnet' && entry.contractId !== null && !signedOff) {
    throw new Error(
      `PactumClient: mainnet contract '${contractName}' cannot be used from manifest until artifact review is signed off.`,
    );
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
    const reason =
      network === 'mainnet'
        ? `Mainnet '${contractName}' contract ID is excluded until artifact review is signed off in config/networks/mainnet.json.`
        : `No '${contractName}' contract ID is pinned for '${network}' in config/networks/${network}.json. Pass 'contractId' explicitly to override.`;
    throw new Error(`PactumClient: ${reason}`);
  }

  return {
    environment: manifest.environment,
    network: manifest.network,
    networkPassphrase: manifest.networkPassphrase,
    networkFingerprint: manifest.networkFingerprint,
    rpcUrl: manifest.rpcUrl,
    contract: contractName,
    contractId: effectiveContractId,
    source: options.overrideContractId ? 'override' : 'manifest',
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
