import {
  AuthUnauthorizedError,
  AuthValidationError,
  ContractAuthResourceLimits,
  ContractAuthStandard,
  ContractAuthVerificationInput,
  ContractAuthVerificationResult,
  ContractAuthVerifier,
} from './types';
import { isContractAddress } from './signature';

export const SUPPORTED_CONTRACT_AUTH_STANDARDS: readonly ContractAuthStandard[] = [
  'soroban_check_auth',
  'sep43_auth_entry',
] as const;

export const DEFAULT_CONTRACT_AUTH_RESOURCE_LIMITS: ContractAuthResourceLimits = {
  maxSignatureBytes: 16_384,
  maxCpuInstructions: 2_000_000,
  maxMemoryBytes: 262_144,
  verificationTimeoutMs: 5_000,
};

export function resolveContractAuthResourceLimits(
  overrides?: Partial<ContractAuthResourceLimits>,
): ContractAuthResourceLimits {
  return {
    maxSignatureBytes:
      overrides?.maxSignatureBytes ?? DEFAULT_CONTRACT_AUTH_RESOURCE_LIMITS.maxSignatureBytes,
    maxCpuInstructions:
      overrides?.maxCpuInstructions ?? DEFAULT_CONTRACT_AUTH_RESOURCE_LIMITS.maxCpuInstructions,
    maxMemoryBytes:
      overrides?.maxMemoryBytes ?? DEFAULT_CONTRACT_AUTH_RESOURCE_LIMITS.maxMemoryBytes,
    verificationTimeoutMs:
      overrides?.verificationTimeoutMs ??
      DEFAULT_CONTRACT_AUTH_RESOURCE_LIMITS.verificationTimeoutMs,
  };
}

/**
 * Verifies a C-account authentication proof under the selected supported
 * authentication standard while binding nonce/domain/network and enforcing
 * strict resource-cost bounds (payload size, timeout, CPU, memory).
 */
export async function verifyContractAuthWithBounds(
  verifier: ContractAuthVerifier | undefined,
  input: ContractAuthVerificationInput,
  supportedStandards: readonly ContractAuthStandard[] = SUPPORTED_CONTRACT_AUTH_STANDARDS,
): Promise<ContractAuthVerificationResult> {
  if (!isContractAddress(input.address)) {
    throw new AuthValidationError(
      'INVALID_CONTRACT_ADDRESS',
      'Contract-account auth requires a valid C-account address',
    );
  }

  if (!supportedStandards.includes(input.standard)) {
    throw new AuthValidationError(
      'UNSUPPORTED_AUTH_STANDARD',
      `Unsupported contract-account authentication standard: ${input.standard}`,
    );
  }

  if (!input.domain || !input.networkPassphrase || !input.nonce || !input.challengeDigest) {
    throw new AuthUnauthorizedError(
      'CHALLENGE_BINDING_MISSING',
      'Contract-account auth requires domain, network, nonce, and challenge digest binding',
    );
  }

  const sigBytes = Buffer.byteLength(input.signature, 'utf8');
  if (sigBytes === 0 || sigBytes > input.resourceLimits.maxSignatureBytes) {
    throw new AuthValidationError(
      'SIGNATURE_SIZE_OUT_OF_BOUNDS',
      `Contract-account auth payload size (${sigBytes} bytes) exceeds allowed limit (${input.resourceLimits.maxSignatureBytes} bytes)`,
    );
  }

  if (!verifier) {
    throw new AuthUnauthorizedError(
      'CONTRACT_AUTH_NOT_CONFIGURED',
      'Contract-account verification is not configured on this server',
    );
  }

  let timeoutHandle: NodeJS.Timeout | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timeoutHandle = setTimeout(() => {
      reject(
        new AuthUnauthorizedError(
          'CONTRACT_AUTH_TIMEOUT',
          'Contract-account verification exceeded resource time budget',
        ),
      );
    }, input.resourceLimits.verificationTimeoutMs);
  });

  let result: ContractAuthVerificationResult;
  try {
    result = await Promise.race([verifier.verifyContractAuth(input), timeoutPromise]);
  } finally {
    if (timeoutHandle) {
      clearTimeout(timeoutHandle);
    }
  }

  if (
    result.cpuInstructions !== undefined &&
    result.cpuInstructions > input.resourceLimits.maxCpuInstructions
  ) {
    throw new AuthUnauthorizedError(
      'CONTRACT_AUTH_RESOURCE_EXCEEDED',
      'Contract-account verification exceeded CPU instruction budget',
    );
  }

  if (
    result.memoryBytes !== undefined &&
    result.memoryBytes > input.resourceLimits.maxMemoryBytes
  ) {
    throw new AuthUnauthorizedError(
      'CONTRACT_AUTH_RESOURCE_EXCEEDED',
      'Contract-account verification exceeded memory budget',
    );
  }

  if (!result.verified) {
    throw new AuthUnauthorizedError(
      'INVALID_CONTRACT_SIGNATURE',
      result.reason ?? 'Contract-account authentication verification failed',
    );
  }

  if (result.standard !== input.standard) {
    throw new AuthUnauthorizedError(
      'INVALID_CONTRACT_SIGNATURE',
      `Contract-account verifier returned standard ${result.standard}, expected ${input.standard}`,
    );
  }

  return result;
}
