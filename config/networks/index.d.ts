export type ManifestEnvironment = 'local' | 'futurenet' | 'testnet' | 'mainnet';
export type ArtifactReviewStatus = 'pending' | 'in_review' | 'approved' | 'rejected';

export interface ArtifactReview {
  status: ArtifactReviewStatus;
  signedOff: boolean;
  reviewedBy: string | null;
  reviewedAt: string | null;
  evidence?: string | null;
  notes?: string | null;
}

export interface ContractDeploymentEntry {
  contractId: string | null;
  crate: string;
  crateVersion: string;
  codeHash: string | null;
  abiVersion: string;
  abiHash: string;
  abiManifest: string;
  storageSchemaVersion: number | null;
  artifactReview: ArtifactReview;
}

export interface EnvironmentManifest {
  schemaVersion: 1;
  environment: ManifestEnvironment;
  network: ManifestEnvironment;
  networkPassphrase: string;
  networkFingerprint: string;
  rpcUrl: string;
  contracts: Record<string, ContractDeploymentEntry>;
  compatibility: {
    requiresPact045: string;
    requiresPact051: string;
    mainnetPolicy: string;
  };
}

export interface ResolvedContractDeployment {
  environment: ManifestEnvironment;
  network: ManifestEnvironment;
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
  abiManifest: string;
  storageSchemaVersion: number | null;
  artifactReview: {
    status: ArtifactReviewStatus;
    signedOff: boolean;
    reviewedBy: string | null;
    reviewedAt: string | null;
  };
}

export interface ResolveDeploymentOptions {
  manifestsDir?: string;
  overrideContractId?: string;
  expectedCodeHash?: string;
  expectedAbiVersion?: string;
  requireSignedOff?: boolean;
}

export class ManifestError extends Error {
  readonly code: string;
  readonly details: Record<string, unknown>;
  constructor(code: string, message: string, details?: Record<string, unknown>);
}

export const MANIFEST_SCHEMA_VERSION: 1;
export const ABI_SCHEMA_VERSION: 1;
export const SUPPORTED_ENVIRONMENTS: readonly ManifestEnvironment[];
export const NETWORK_PASSPHRASES: Readonly<Record<ManifestEnvironment, string>>;

export function resolveContractDeployment(
  environment: ManifestEnvironment,
  contractName?: string,
  options?: ResolveDeploymentOptions,
): ResolvedContractDeployment;
