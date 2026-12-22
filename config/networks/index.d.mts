export type ManifestEnvironment = 'local' | 'futurenet' | 'testnet' | 'mainnet';
export type ArtifactReviewStatus = 'pending' | 'in_review' | 'approved' | 'rejected' | 'unverified';

export interface DeployableContractSpec {
  readonly name: string;
  readonly dir: string;
  readonly abiVersion: string;
  readonly storageSchemaVersion: number | null;
}

export interface ArtifactReview {
  status: Exclude<ArtifactReviewStatus, 'unverified'>;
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
  explorerBaseUrl: string | null;
  contracts: Record<string, ContractDeploymentEntry>;
  compatibility: {
    requiresPact045: string;
    requiresPact051: string;
    mainnetPolicy: string;
  };
}

export interface AbiParam {
  name: string;
  type: string;
}

export interface AbiMethod {
  name: string;
  params: AbiParam[];
  returns: string;
}

export interface AbiStructType {
  name: string;
  kind: 'struct';
  fields: AbiParam[];
}

export interface AbiEnumVariant {
  name: string;
  value?: number;
  types?: string[];
  fields?: AbiParam[];
}

export interface AbiEnumType {
  name: string;
  kind: 'enum';
  variants: AbiEnumVariant[];
}

export type AbiContractType = AbiStructType | AbiEnumType;

export interface AbiErrorEntry {
  enum: string;
  name: string;
  code: number;
}

export interface ContractAbiManifest {
  schemaVersion: 1;
  contract: string;
  crate: string;
  crateVersion: string;
  abiVersion: string;
  sorobanSdkVersion: string | null;
  source: string;
  abiHash: string;
  methodCount: number;
  typeCount: number;
  errorCount: number;
  methods: AbiMethod[];
  types: AbiContractType[];
  errors: AbiErrorEntry[];
}

export interface GeneratedAbiResult {
  contract: string;
  path: string;
  abiVersion: string;
  abiHash: string;
  methodCount: number;
  typeCount: number;
  errorCount: number;
  changed: boolean;
}

export interface ValidationIssue {
  code: string;
  message: string;
  [key: string]: unknown;
}

export interface ClientDriftCheckResult {
  file: string;
  label: string;
  ok: boolean;
  observed?: string;
  skipped?: boolean;
}

export interface ValidateManifestsOptions {
  manifestsDir?: string;
  contractsDir?: string;
  abiOnly?: boolean;
  skipClientDrift?: boolean;
}

export interface ValidateManifestsResult {
  valid: boolean;
  issues: ValidationIssue[];
  checkedAbis: Array<{
    contract: string;
    abiVersion: string;
    abiHash: string;
    methodCount: number;
    typeCount: number;
    errorCount: number;
  }>;
  checkedEnvironments: Array<{
    environment: ManifestEnvironment;
    networkFingerprint: string;
    contractCount: number;
    pinnedContractIds: string[];
  }>;
  checkedClients: ClientDriftCheckResult[];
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
  manifestVerified: boolean;
  crate: string;
  crateVersion: string | null;
  codeHash: string | null;
  abiVersion: string | null;
  abiHash: string | null;
  abiManifest: string | null;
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

export interface ComposeServiceContractIdResult {
  found: boolean;
  raw: string | null;
  defaultValue: string | null;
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
export const DEPLOYABLE_CONTRACTS: readonly DeployableContractSpec[];

export function sha256Hex(input: string | Uint8Array): string;
export function networkFingerprint(passphrase: string): string;
export function canonicalJson(value: unknown): string;
export function isValidContractId(value: unknown): value is string;
export function isValidIsoDateOrTimestamp(value: unknown): value is string;
export function scanForSecrets(
  value: unknown,
  contextPath?: string,
  issues?: ValidationIssue[],
): ValidationIssue[];
export function extractContractMethodsFromSource(rustSource: string): AbiMethod[];
export function extractReachableContractTypes(
  crateDir: string,
  methods: AbiMethod[],
): AbiContractType[];
export function extractContractErrorsFromCrate(crateDir: string): AbiErrorEntry[];
export function extractContractAbi(
  contractSpec: DeployableContractSpec,
  contractsDir?: string,
): ContractAbiManifest;
export function generateAbiManifests(options?: {
  manifestsDir?: string;
  contractsDir?: string;
}): GeneratedAbiResult[];
export function extractComposeServiceContractId(
  composeContent: string,
  serviceName: string,
): ComposeServiceContractIdResult;
export function validateClientDrift(
  expectedTestnetRegistryId: string | null,
  issues?: ValidationIssue[],
  repoRoot?: string,
): ClientDriftCheckResult[];
export function validateManifests(options?: ValidateManifestsOptions): ValidateManifestsResult;
export function resolveContractDeployment(
  environment: ManifestEnvironment,
  contractName?: string,
  options?: ResolveDeploymentOptions,
): ResolvedContractDeployment;
